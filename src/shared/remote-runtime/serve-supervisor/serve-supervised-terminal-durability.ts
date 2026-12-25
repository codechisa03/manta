/** Set by `manta serve` on its mantad child: '1' when a service manager supervises it, '' otherwise. */
export const MANTA_SERVE_SUPERVISED_ENV = 'MANTA_SERVE_SUPERVISED'

/** EX_TEMPFAIL: a supervised mantad had no terminal daemon, so its terminals would die on restart. */
export const MANTAD_EXIT_TERMINALS_NOT_DURABLE = 75
