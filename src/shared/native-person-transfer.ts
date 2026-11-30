import { z } from "zod";
import {
  nativeTransferQuerySchema,
  nativeTransferPayloadSchema,
} from "./native-transfer-activation";
import { directoryPayloadSchema } from "./portable-party-directory";
export const personTransferQuerySchema = nativeTransferQuerySchema.extend({
  authorityId: z.string().min(1).max(160),
});
export const personTransferDirectorySchema = directoryPayloadSchema.extend({
  policyVersion: z.literal("native-person-transfer-directory-1"),
  transferQuery: personTransferQuerySchema,
  historyHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const personTransferDirectoryEnvelopeSchema = z.strictObject({
  payload: personTransferDirectorySchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export const personTransferPayloadSchema = nativeTransferPayloadSchema.extend({
  policyVersion: z.literal("native-person-transfer-proof-1"),
  query: personTransferQuerySchema,
  directory: personTransferDirectoryEnvelopeSchema,
});
export const personTransferEnvelopeSchema = z.strictObject({
  payload: personTransferPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
