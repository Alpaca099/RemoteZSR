import type { ImageSourcePropType } from "react-native";
import backSprite from "../../assets/mascot/dafeiyu/back.png";
import frontSprite from "../../assets/mascot/dafeiyu/front.png";
import sideSprite from "../../assets/mascot/dafeiyu/side.png";

export interface MascotSkinPack {
  readonly id: string;
  readonly displayName: string;
  readonly front: ImageSourcePropType;
  readonly side: ImageSourcePropType;
  readonly back: ImageSourcePropType;
  /** Width-to-height ratio of the three-view sprite pack. */
  readonly aspectRatio: number;
}

/**
 * Swappable mascot skin pack.
 * Internal beta uses MIT-licensed sprites from `1190fasheqi/dafeiyu-pet` (see LICENSE-MIT.txt).
 * For commercial release, replace the 3 PNGs under `packages/app/assets/mascot/dafeiyu/` with
 * original LMP artwork — zero UI or animation code changes required.
 */
export const ACTIVE_MASCOT_SKIN: MascotSkinPack = {
  id: "dafeiyu-beta",
  displayName: "大肥鱼",
  front: frontSprite,
  side: sideSprite,
  back: backSprite,
  aspectRatio: 0.74,
};
