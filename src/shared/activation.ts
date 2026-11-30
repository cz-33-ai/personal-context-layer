/** Same-instance transaction contract; owner HTTP additionally requires explicit server rollout configuration and verified session fences. */
export interface PreparedActivationInput {
  preparationRunId: string;
  restoreRunId: string;
  maintenance: { token: string; epoch: number };
  acknowledgement: "unique_truth_forward_repair_only";
  idempotencyKey: string;
}
export interface ActivationReceipt {
  activationId: string;
  preparationRunId: string;
  restoreRunId: string;
  status: "activated";
  writeEpoch: number;
  repairPolicy: "forward_only";
  trust: "same_instance_current_control";
  duplicate: boolean;
}
