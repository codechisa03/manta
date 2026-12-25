import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartArgs,
  DesktopAccountDeletionStartResult
} from '../../../shared/manta-profiles/account-deletion'
import type {
  MantaCloudSignInProgress,
  ConnectCurrentMantaProfileResult,
  CreateCloudLinkedMantaProfileArgs,
  CreateCloudLinkedMantaProfileResult,
  CreateLocalMantaProfileArgs,
  CreateLocalMantaProfileResult,
  FindMantaProfileProjectsByPathArgs,
  FindMantaProfileProjectsByPathResult,
  MantaProfileAuthStatus,
  MantaProfileListResult,
  RefreshCurrentMantaProfileAuthResult,
  SelectMantaProfileOrgArgs,
  SelectMantaProfileOrgResult,
  SignOutCurrentMantaProfileArgs,
  SignOutCurrentMantaProfileResult,
  SwitchMantaProfileArgs,
  SwitchMantaProfileResult,
  TransferMantaProfileProjectArgs,
  TransferMantaProfileProjectResult
} from '../../../shared/manta-profiles/manta-profiles'
import type {
  MantaCloudConsoleOpenArgs,
  MantaCloudConsoleOpenResult
} from '../../../shared/manta-cloud-console'

export type MantaProfileApi = {
  /** True when main detected an OS managed policy at birth, before async authStatus resolves. */
  initialManagedDevice?: boolean
  list: () => Promise<MantaProfileListResult>
  authStatus: () => Promise<MantaProfileAuthStatus>
  /** Fires when main changed the stored auth status on its own (e.g. a revoked session). */
  onAuthStatusChanged: (callback: () => void) => () => void
  createLocal: (args?: CreateLocalMantaProfileArgs) => Promise<CreateLocalMantaProfileResult>
  createCloudLinked: (
    args?: CreateCloudLinkedMantaProfileArgs
  ) => Promise<CreateCloudLinkedMantaProfileResult>
  switchProfile: (args: SwitchMantaProfileArgs) => Promise<SwitchMantaProfileResult>
  transferProject: (
    args: TransferMantaProfileProjectArgs
  ) => Promise<TransferMantaProfileProjectResult>
  findProjectProfiles: (
    args: FindMantaProfileProjectsByPathArgs
  ) => Promise<FindMantaProfileProjectsByPathResult>
  connectCurrent: () => Promise<ConnectCurrentMantaProfileResult>
  signInProgress: () => Promise<MantaCloudSignInProgress | null>
  onSignInProgressChanged: (
    callback: (progress: MantaCloudSignInProgress | null) => void
  ) => () => void
  cancelSignIn: () => Promise<void>
  refreshAuth: () => Promise<RefreshCurrentMantaProfileAuthResult>
  signOutCurrent: (args?: SignOutCurrentMantaProfileArgs) => Promise<SignOutCurrentMantaProfileResult>
  selectOrg: (args: SelectMantaProfileOrgArgs) => Promise<SelectMantaProfileOrgResult>
  /** Opens a web console page in the system browser, signed in when auth issues a ticket. */
  openCloudConsole: (args: MantaCloudConsoleOpenArgs) => Promise<MantaCloudConsoleOpenResult>
  accountDeletionPreview: () => Promise<AccountDeletionPreviewResult>
  accountDeletionStart: (
    args: AccountDeletionStartArgs
  ) => Promise<DesktopAccountDeletionStartResult>
}
