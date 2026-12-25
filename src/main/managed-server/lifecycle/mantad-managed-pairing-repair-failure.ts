export const MANTAD_PAIRING_REPAIR_FAILED_CODE = 'mantad_pairing_repair_failed'

export class MantadManagedPairingRepairFailedError extends Error {
  readonly code = MANTAD_PAIRING_REPAIR_FAILED_CODE
  constructor(reason: string) {
    super(
      `${MANTAD_PAIRING_REPAIR_FAILED_CODE}: the Manta server on this host no longer accepts this ` +
        `computer, and Manta couldn't pair with it again over SSH: ${reason}. Nothing on the host ` +
        `was stopped; its terminals can't be verified until Manta pairs again. Connect again to retry.`
    )
    this.name = 'MantadManagedPairingRepairFailedError'
  }
}
