import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentSkillSelection } from "@getpaseo/protocol/messages";
import {
  isLegacyCodexCopy,
  listFilesRecursive,
  readManagedFilesManifest,
  removeSkill,
  syncSkills,
} from "./sync.js";

export type SkillsState = "not-installed" | "up-to-date" | "drift";

export type SkillOp =
  | { kind: "add"; name: string }
  | { kind: "update"; name: string }
  | { kind: "delete"; name: string };

/** What the user asked to have installed. `all` follows the bundle as it grows. */
export type SkillSelection = AgentSkillSelection;

export interface SkillsStatus {
  state: SkillsState;
  ops: SkillOp[];
  /** Every skill the bundle currently ships, sorted. The selectable catalog. */
  available: string[];
  /**
   * Managed skills with a directory in at least one agent home, sorted. An `add`
   * op means "missing from at least one target", so it cannot answer whether
   * there is anything on disk to delete — this can.
   */
  installed: string[];
}

export interface SkillTargets {
  sourceDir: string;
  /**
   * Ordered active install roots. Append new roots to the end so transaction
   * backup indices remain stable across daemon upgrades.
   */
  installDirs: readonly string[];
  /** Legacy dedicated Codex root, retired on sync unless it aliases an install root. */
  codexDir: string;
}

export const RETIRED_BRAND_SKILL_NAMES = [
  "paseo",
  "paseo-advisor",
  "paseo-committee",
  "paseo-handoff",
  "paseo-help",
  "paseo-plugin",
] as const;

const RETIRED_BRAND_SKILL_RENAMES: Readonly<Record<string, string>> = {
  paseo: "lmp",
  "paseo-advisor": "lmp-advisor",
  "paseo-committee": "lmp-committee",
  "paseo-handoff": "lmp-handoff",
};

// Names the bundle used to ship. They are never selectable, but every scan still
// covers them so an older install's copies get cleaned up.
export const LEGACY_SKILL_NAMES = [
  ...RETIRED_BRAND_SKILL_NAMES,
  "paseo-chat",
  "paseo-epic",
  "paseo-loop",
  "paseo-orchestrate",
  "paseo-orchestrator",
] as const;

type SkillFiles = Map<string, string>;
type TargetSkills = Map<string, SkillFiles>;

/**
 * The bundle directory is the catalog. Reading it instead of a hardcoded list is
 * what makes `all` pick up skills added in a later release with no code change.
 */
async function listBundledSkills(sourceDir: string): Promise<string[]> {
  const entries = await fs.readdir(sourceDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(compareStrings);
}

/** Every name Paseo owns on disk: what it ships now plus what it used to ship. */
function managedSkillNames(available: readonly string[]): string[] {
  return [...new Set([...available, ...LEGACY_SKILL_NAMES])].sort(compareStrings);
}

/** The names a convergence may create, replace, or delete. */
export async function listManagedSkillNames(sourceDir: string): Promise<string[]> {
  return managedSkillNames(await listBundledSkills(sourceDir));
}

function resolveDesiredSkills(
  selection: SkillSelection,
  available: readonly string[],
): Set<string> {
  if (selection.mode === "all") return new Set(available);
  const chosen = new Set(selection.skills);
  return new Set(available.filter((name) => chosen.has(name)));
}

async function hashSkillDir(skillDir: string): Promise<SkillFiles | null> {
  const stat = await fs.stat(skillDir).catch(() => null);
  if (!stat?.isDirectory()) return null;

  const rels = await listFilesRecursive(skillDir);
  const files: SkillFiles = new Map();
  for (const rel of rels) {
    const buf = await fs.readFile(path.join(skillDir, rel));
    const sha = createHash("sha256").update(buf).digest("hex");
    files.set(toPosix(rel), sha);
  }
  return files;
}

async function hashSkills(rootDir: string, names: readonly string[]): Promise<TargetSkills> {
  const out: TargetSkills = new Map();
  for (const name of names) {
    const files = await hashSkillDir(path.join(rootDir, name));
    if (files !== null) out.set(name, files);
  }
  return out;
}

function diff(
  bundle: TargetSkills,
  disks: readonly TargetSkills[],
  names: readonly string[],
  desired: ReadonlySet<string>,
): SkillOp[] {
  const ops: SkillOp[] = [];
  for (const name of names) {
    const b = desired.has(name) ? bundle.get(name) : undefined;
    const targetFiles = disks.map((disk) => disk.get(name));
    const installedTargets = targetFiles.filter(
      (files): files is SkillFiles => files !== undefined,
    );
    if (b) {
      const missingTargets = installedTargets.length < disks.length;
      const changedTargets = installedTargets.some((files) => !bundleFilesMatch(b, files));
      if (missingTargets) ops.push({ kind: "add", name });
      else if (changedTargets) ops.push({ kind: "update", name });
    } else if (installedTargets.length > 0) {
      ops.push({ kind: "delete", name });
    }
  }
  ops.sort((a, b) => compareStrings(a.name, b.name));
  return ops;
}

/** Retired copies stay in `ops` for removal but never count as an installation. */
function hasInstalledBundledSkill(
  disks: readonly TargetSkills[],
  available: readonly string[],
): boolean {
  return disks.some((disk) => available.some((name) => disk.has(name)));
}

function installedSkillNames(disks: readonly TargetSkills[], names: readonly string[]): string[] {
  return names.filter((name) => disks.some((disk) => disk.has(name)));
}

function bundleFilesMatch(bundle: SkillFiles, disk: SkillFiles): boolean {
  for (const [rel, sha] of bundle) {
    if (disk.get(rel) !== sha) return false;
  }
  return true;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export async function getSkillsStatus(
  targets: SkillTargets,
  selection: SkillSelection,
): Promise<SkillsStatus> {
  const available = await listBundledSkills(targets.sourceDir);
  const names = managedSkillNames(available);
  const [bundle, codexDisk, ...disks] = await Promise.all([
    hashSkills(targets.sourceDir, available),
    hashSkills(targets.codexDir, names),
    ...targets.installDirs.map((root) => hashSkills(root, names)),
  ]);
  const desired = resolveDesiredSkills(selection, available);
  const ops = diff(bundle, disks, names, desired);
  for (const name of codexDisk.keys()) {
    if (ops.some((op) => op.name === name)) continue;
    if (!(await isLegacyCodexCopy(name, targets))) continue;
    if (!desired.has(name)) ops.push({ kind: "delete", name });
    else if (await readManagedFilesManifest(path.join(targets.codexDir, name))) {
      ops.push({ kind: "update", name });
    }
  }
  ops.sort((a, b) => compareStrings(a.name, b.name));
  const allDisks = [...disks, codexDisk];
  const installed = installedSkillNames(allDisks, names);

  if (!hasInstalledBundledSkill(allDisks, available))
    return { state: "not-installed", ops, available, installed };
  if (ops.length === 0) return { state: "up-to-date", ops, available, installed };
  return { state: "drift", ops, available, installed };
}

async function applySkills(
  targets: SkillTargets,
  selection: SkillSelection,
  initialStatus?: SkillsStatus,
): Promise<SkillsStatus> {
  const status = initialStatus ?? (await getSkillsStatus(targets, selection));

  const writes = status.ops
    .filter((op) => op.kind === "add" || op.kind === "update")
    .map((op) => op.name);
  if (writes.length > 0) {
    await syncSkills({
      sourceDir: targets.sourceDir,
      installDirs: targets.installDirs,
      codexDir: targets.codexDir,
      skillNames: writes,
    });
  }

  for (const op of status.ops) {
    if (op.kind !== "delete") continue;
    await removeSkill(op.name, {
      installDirs: targets.installDirs,
      codexDir: targets.codexDir,
    });
  }

  return getSkillsStatus(targets, selection);
}

export async function installSkills(
  targets: SkillTargets,
  selection: SkillSelection,
  /** Apply exactly this plan instead of rescanning, so a confirmed plan is the applied plan. */
  plan?: SkillsStatus,
): Promise<SkillsStatus> {
  return applySkills(targets, selection, plan);
}

export async function updateSkills(
  targets: SkillTargets,
  selection: SkillSelection,
): Promise<SkillsStatus> {
  const status = await getSkillsStatus(targets, selection);
  return applySkills(targets, selection, nonDestructivePlan(status));
}

function nonDestructivePlan(status: SkillsStatus): SkillsStatus {
  return { ...status, ops: status.ops.filter((op) => op.kind !== "delete") };
}

export async function autoUpdateInstalledSkills(
  targets: SkillTargets,
  selection: SkillSelection,
): Promise<SkillsStatus> {
  const status = await getSkillsStatus(targets, selection);
  if (status.state !== "drift") return status;
  // Automatic maintenance may repair selected skills, but removal is an
  // interactive operation because managed directories can contain user files.
  return applySkills(targets, selection, nonDestructivePlan(status));
}

async function isUnmodifiedManagedSkillDir(skillDir: string): Promise<boolean> {
  const manifest = await readManagedFilesManifest(skillDir);
  if (!manifest) return false;
  const files = await hashSkillDir(skillDir);
  if (!files) return false;
  for (const [rel, sha] of files) {
    if (manifest.files[rel] !== sha) return false;
  }
  return true;
}

function mapRetiredSelection(
  selection: SkillSelection,
  available: readonly string[],
): { selection: SkillSelection; changed: boolean } {
  if (selection.mode !== "custom") return { selection, changed: false };
  const availableSet = new Set(available);
  const mapped: string[] = [];
  let changed = false;
  for (const name of selection.skills) {
    const renamed = RETIRED_BRAND_SKILL_RENAMES[name];
    if (renamed && availableSet.has(renamed)) {
      if (!mapped.includes(renamed)) mapped.push(renamed);
      changed = true;
    } else if (availableSet.has(name)) {
      if (!mapped.includes(name)) mapped.push(name);
    } else {
      changed = true;
    }
  }
  return { selection: changed ? { mode: "custom", skills: mapped } : selection, changed };
}

/**
 * Safely migrates unmodified managed legacy `paseo*` skill copies installed before the LMP
 * rename: deletes only directories whose files still strictly match `.paseo-managed-files.json`,
 * then installs the replacement `lmp*` bundled skills. Any directory containing user edits or
 * extra files is left untouched.
 */
export async function migrateRetiredBrandSkills(
  targets: SkillTargets,
  selection: SkillSelection,
): Promise<{ migrated: boolean; selection: SkillSelection; selectionChanged: boolean }> {
  const available = await listBundledSkills(targets.sourceDir);
  const availableSet = new Set(available);
  const retiredToCheck = RETIRED_BRAND_SKILL_NAMES.filter((name) => !availableSet.has(name));
  if (retiredToCheck.length === 0) {
    return { migrated: false, selection, selectionChanged: false };
  }

  const roots = [...new Set([...targets.installDirs, targets.codexDir])];
  let removedAny = false;
  for (const name of retiredToCheck) {
    for (const root of roots) {
      const skillDir = path.join(root, name);
      if (!(await isUnmodifiedManagedSkillDir(skillDir))) continue;
      await fs.rm(skillDir, { recursive: true, force: true });
      removedAny = true;
    }
  }

  if (!removedAny) {
    return { migrated: false, selection, selectionChanged: false };
  }

  const mapped = mapRetiredSelection(selection, available);
  const desired = resolveDesiredSkills(mapped.selection, available);
  if (desired.size > 0) {
    await syncSkills({
      sourceDir: targets.sourceDir,
      installDirs: targets.installDirs,
      codexDir: targets.codexDir,
      skillNames: [...desired].sort(compareStrings),
    });
  }
  return { migrated: true, selection: mapped.selection, selectionChanged: mapped.changed };
}

export async function uninstallSkills(
  targets: SkillTargets,
  selection: SkillSelection,
): Promise<SkillsStatus> {
  const available = await listBundledSkills(targets.sourceDir);
  let hasError = false;
  let firstError: unknown = null;
  for (const name of managedSkillNames(available)) {
    try {
      await removeSkill(name, {
        installDirs: targets.installDirs,
        codexDir: targets.codexDir,
      });
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
  }
  if (hasError) throw firstError;
  return getSkillsStatus(targets, selection);
}
