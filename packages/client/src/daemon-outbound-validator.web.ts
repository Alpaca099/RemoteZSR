import { WSOutboundMessageSchema, type WSOutboundMessage } from "@getpaseo/protocol/messages";
import {
  safeParseSkippingUnknownVariants,
  type WireReadResult,
  type WireValidator,
} from "@getpaseo/protocol/validation/unknown-variants";

// The web/Electron renderer uses the Zod schema directly instead of the 13 MB zod-aot
// validator bundle; message validation is far less hot than native streaming and keeps the
// renderer bundle small.
const outboundValidator = WSOutboundMessageSchema as unknown as WireValidator<WSOutboundMessage>;

export function validateWSOutboundMessage(input: unknown): WireReadResult<WSOutboundMessage> {
  return safeParseSkippingUnknownVariants(outboundValidator, input);
}
