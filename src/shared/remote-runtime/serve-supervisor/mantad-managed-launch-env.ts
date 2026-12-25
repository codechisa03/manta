/** Managed launches alone enable idle exit and name the activation fence that keeps updates/rollbacks alive.
 * Dependency-free so the mantad launcher can read it. */
export const MANTAD_MANAGED_ACTIVATION_ROOT_ENV = 'MANTA_MANTAD_MANAGED_ACTIVATION_ROOT'

/** Host login env naming a machine's own managed-server data on a shared home; clones copy /etc/machine-id. */
export const MANTA_MACHINE_NAME_ENV = 'MANTA_MACHINE_NAME'
