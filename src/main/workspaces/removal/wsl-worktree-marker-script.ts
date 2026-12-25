import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type {
  CheckoutMarkerState,
  RemoveLocalWorktreeMarkerOptions
} from './local-worktree-filesystem'

const PARSE_MANTA_GITDIR_LINE = [
  'manta_line=$(LC_ALL=C head -n 1 ./.git)',
  'manta_line="${manta_line%"${manta_line##*[![:space:]]}"}"',
  'case "$manta_line" in [Gg][Ii][Tt][Dd][Ii][Rr]:*) manta_gitdir=${manta_line#*:}; manta_gitdir="${manta_gitdir#"${manta_gitdir%%[![:space:]]*}"}" ;; *) manta_gitdir="" ;; esac'
].join(' && ')

const VERIFY_MARKER_BATCH_AND_RM = quotePosixShell(
  [
    'manta_t=$1; manta_rm=$2; manta_mid=$3; manta_sgd=$4; shift 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_t" 2>/dev/null)" = "$manta_rm" ] || exit 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- . 2>/dev/null)" = "$manta_rm" ] || exit 4;',
    "if manta_m=$(LC_ALL=C stat -c '%F#%d:%i' -- ./.git 2>&1); then",
    "case \"$manta_m\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac;",
    '[ "${manta_m#*#}" = "$manta_mid" ] || exit 4;',
    'manta_line=$(LC_ALL=C head -n 1 ./.git) || exit 4;',
    'manta_line="${manta_line%"${manta_line##*[![:space:]]}"}";',
    'case "$manta_line" in [Gg][Ii][Tt][Dd][Ii][Rr]:*) manta_gd=${manta_line#*:}; manta_gd="${manta_gd#"${manta_gd%%[![:space:]]*}"}" ;; *) manta_gd="" ;; esac;',
    '[ "$manta_gd" = "$manta_sgd" ] || exit 4;',
    'LC_ALL=C exec rm -rf -- "$@";',
    "else case \"$manta_m\" in *': No such file or directory'|*': Not a directory') exit 0 ;; *) printf '%s\\n' \"$manta_m\" >&2; exit 1 ;; esac; fi"
  ].join(' ')
)

const VERIFY_MARKERLESS_BATCH_AND_RM = quotePosixShell(
  [
    'manta_t=$1; manta_rm=$2; shift 2;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_t" 2>/dev/null)" = "$manta_rm" ] || exit 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- . 2>/dev/null)" = "$manta_rm" ] || exit 4;',
    "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;",
    'LC_ALL=C exec rm -rf -- "$@"'
  ].join(' ')
)

// Pin the sweep to a subshell cwd verified against manta_root_meta, re-verify before each rm batch, and exit the subshell before rmdir (#16463).
export function buildWslMarkerLastScript(
  target: string,
  {
    expectedMarker,
    forbidAnyMarker = false,
    expectedRoot,
    requireMarker = false
  }: RemoveLocalWorktreeMarkerOptions
): string {
  const expectedClause = forbidAnyMarker
    ? ' || true'
    : expectedMarker !== undefined
      ? ` || [ "$manta_gitdir#$manta_marker_ino" != ${quotePosixShell(expectedMarker)} ]`
      : ''
  const expectedRootClause =
    expectedRoot !== undefined
      ? `if [ "\${manta_root_meta#*#}" != ${quotePosixShell(expectedRoot)} ]; then exit 4; fi;`
      : ''
  const markerlessBranch = requireMarker
    ? "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;"
    : [
        "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi &&",
        `manta_find_status=0; LC_ALL=C find -P . -mindepth 1 -maxdepth 1 ! -name .git -exec sh -c ${VERIFY_MARKERLESS_BATCH_AND_RM} sh "$manta_target" "$manta_root_meta" {} + || manta_find_status=$?;`,
        'manta_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_target") || exit $? &&',
        'case "$manta_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac &&',
        'if [ "$manta_cur_root" != "$manta_root_meta" ]; then exit 4; fi &&',
        "if manta_after=$(LC_ALL=C stat -c '%F' -- ./.git 2>&1); then exit 4;",
        'else case "$manta_after" in *\': No such file or directory\'|*\': Not a directory\') if [ "$manta_find_status" -ne 0 ]; then exit "$manta_find_status"; fi ;; *) printf \'%s\\n\' "$manta_after" >&2; exit 1 ;; esac; fi;'
      ].join(' ')
  return [
    `manta_target=${target};`,
    'manta_root_meta=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_target") || exit $?;',
    'case "$manta_root_meta" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac;',
    expectedRootClause,
    '( cd -P -- "$manta_target" || exit $?;',
    "manta_pwd_meta=$(LC_ALL=C stat -c '%F#%d:%i' -- .) || exit $?;",
    'if [ "$manta_pwd_meta" != "$manta_root_meta" ]; then exit 4; fi;',
    "if manta_meta=$(LC_ALL=C stat -c '%F#%d:%i#%i' -- ./.git 2>&1); then manta_has_git=1;",
    "else case \"$manta_meta\" in *': No such file or directory'|*': Not a directory') manta_has_git=0 ;; *) printf '%s\\n' \"$manta_meta\" >&2; exit 1 ;; esac; fi;",
    'if [ "$manta_has_git" = 1 ]; then',
    "case \"$manta_meta\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac &&",
    'manta_rest=${manta_meta#*#} && manta_marker_id=${manta_rest%#*} && manta_marker_ino=${manta_rest#*#} &&',
    `${PARSE_MANTA_GITDIR_LINE} &&`,
    `if [ -z "$manta_gitdir" ]${expectedClause}; then exit 4; fi &&`,
    'manta_saved_gitdir=$manta_gitdir &&',
    `manta_find_status=0; if [ -n "$(LC_ALL=C find -P . -mindepth 1 -maxdepth 1 -name .git -print)" ]; then LC_ALL=C find -P . -mindepth 1 -maxdepth 1 ! -name .git -exec sh -c ${VERIFY_MARKER_BATCH_AND_RM} sh "$manta_target" "$manta_root_meta" "$manta_marker_id" "$manta_saved_gitdir" {} + || manta_find_status=$?; else LC_ALL=C find -P . -mindepth 1 -maxdepth 1 \\( ! -iname .git -o ! -samefile ./.git \\) -exec sh -c ${VERIFY_MARKER_BATCH_AND_RM} sh "$manta_target" "$manta_root_meta" "$manta_marker_id" "$manta_saved_gitdir" {} + || manta_find_status=$?; fi;`,
    'manta_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_target") || exit $? &&',
    'case "$manta_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac &&',
    'if [ "$manta_cur_root" != "$manta_root_meta" ]; then exit 4; fi &&',
    "if manta_after=$(LC_ALL=C stat -c '%F#%d:%i' -- ./.git 2>&1); then",
    "case \"$manta_after\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac &&",
    'if [ "${manta_after#*#}" != "$manta_marker_id" ]; then exit 4; fi &&',
    `${PARSE_MANTA_GITDIR_LINE} &&`,
    'if [ "$manta_gitdir" != "$manta_saved_gitdir" ]; then exit 4; fi &&',
    'if [ "$manta_find_status" -ne 0 ]; then exit "$manta_find_status"; fi &&',
    'LC_ALL=C rm -f -- ./.git;',
    'else case "$manta_after" in *\': No such file or directory\'|*\': Not a directory\') if [ "$manta_find_status" -ne 0 ]; then exit "$manta_find_status"; fi ;; *) printf \'%s\\n\' "$manta_after" >&2; exit 1 ;; esac; fi;',
    'else',
    markerlessBranch,
    'fi ) || exit $?;',
    'manta_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_target") || exit $?;',
    'case "$manta_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac;',
    'if [ "$manta_cur_root" != "$manta_root_meta" ]; then exit 4; fi;',
    'if ! LC_ALL=C rmdir -- "$manta_target"; then',
    'if LC_ALL=C stat -c \'%F\' -- "$manta_target/.git" >/dev/null 2>&1; then exit 4; fi;',
    'manta_after_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_target" 2>/dev/null || true);',
    'if [ -n "$manta_after_root" ] && [ "$manta_after_root" != "$manta_root_meta" ]; then exit 4; fi;',
    'if [ -n "$(LC_ALL=C ls -A -- "$manta_target" 2>/dev/null)" ]; then exit 5; fi;',
    'exit 1;',
    'fi'
  ]
    .filter(Boolean)
    .join(' ')
}

const VERIFY_ADMIN_BACKLINK = [
  'manta_file="$manta_admin/gitdir" &&',
  '[ -f "$manta_file" ] && [ ! -L "$manta_file" ] && [ "$(stat -c "%s" -- "$manta_file")" -le 4096 ] &&',
  'manta_back=$(head -n 1 -- "$manta_file") &&',
  'case "$manta_back" in /*) ;; *) manta_back="$manta_admin/$manta_back" ;; esac &&',
  '[ "${manta_back##*/}" = .git ] &&',
  '[ "${manta_git%/*}" -ef "${manta_back%/*}" ] &&'
]

// An archive hook can restore a git-annex symlink. Only this checkout's own admin directory qualifies.
export const wslArchiveSymlinkMarker = [
  "'symbolic link#'*)",
  'manta_admin=$(CDPATH= cd -P -- "$manta_git" && pwd -P) &&',
  'manta_id=$(stat -c "%d:%i" -- "$manta_admin") &&',
  ...VERIFY_ADMIN_BACKLINK,
  '[ "$(LC_ALL=C stat -c "%F#%d:%i#%i" -- "$manta_git")" = "$manta_meta" ] &&',
  '[ "$(stat -Lc "%d:%i" -- "$manta_git")" = "$manta_id" ] &&',
  'printf "file:symlink:%s\\ngitdir: %s\\n" "$manta_id" "$manta_admin" || printf "other\\n" ;;'
].join(' ')

export function wslAdminIdentityScript(target: string, gitdir: string): string {
  return [
    `CDPATH= cd -P -- ${target}`,
    `manta_admin=$(CDPATH= cd -P -- ${quotePosixShell(gitdir)} && pwd -P)`,
    'manta_id=$(stat -c "%d:%i" -- "$manta_admin")',
    'printf "%s#symlink:%s\\n" "$manta_admin" "$manta_id"'
  ].join(' && ')
}

export const WSL_MARKER_READ_EXIT_1 = 7
export const WSL_MARKER_READ_EXIT_OTHER = 8

export function parseWslCheckoutMarkerOutput(stdout: string): CheckoutMarkerState {
  const newline = stdout.indexOf('\n')
  const header = (newline === -1 ? stdout : stdout.slice(0, newline)).replace(/\r$/, '')
  if (header === 'absent') {
    return { kind: 'absent' }
  }
  if (!header.startsWith('file:')) {
    return { kind: 'other' }
  }
  const ino = header.slice('file:'.length).trim()
  const rest = newline === -1 ? '' : stdout.slice(newline + 1)
  const gitdir = parseGitdirMarkerPayload(rest)
  return ino && gitdir ? { kind: 'file', identity: `${gitdir}#${ino}` } : { kind: 'other' }
}

export function wslCheckoutMarkerReadBody(recognizeAnnexLink = false): string {
  return [
    'manta_meta=$(LC_ALL=C stat -c \'%F#%d:%i#%i\' -- "$manta_git") &&',
    'case "$manta_meta" in',
    ...(recognizeAnnexLink ? [wslArchiveSymlinkMarker] : []),
    "'regular file#'*|'regular empty file#'*)",
    'manta_rest=${manta_meta#*#};',
    'manta_id=${manta_rest%#*};',
    'manta_ino=${manta_rest#*#};',
    'manta_line=$(LC_ALL=C head -n 1 -- "$manta_git") &&',
    'manta_after=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$manta_git") &&',
    'case "$manta_after" in',
    '\'regular file#\'*|\'regular empty file#\'*) [ "${manta_after#*#}" = "$manta_id" ] && printf \'file:%s\\n%s\\n\' "$manta_ino" "$manta_line" || printf \'other\\n\' ;;',
    "*) printf 'other\\n' ;;",
    'esac ;;',
    "*) printf 'other\\n' ;;",
    'esac'
  ].join(' ')
}

export function wslUnlockedWorktreeScript(
  repo: string,
  checkout: string,
  gitdir: string,
  common?: string,
  options?: { includeMarker?: boolean; recognizeAnnexLink?: boolean }
): string {
  const unlockedBranch = options?.includeMarker
    ? [
        "printf 'unlocked\\n';",
        `{ ${wslCheckoutMarkerReadBody(options.recognizeAnnexLink)}; } || { manta_rc=$?; [ "$manta_rc" -eq 1 ] && exit ${WSL_MARKER_READ_EXIT_1}; exit ${WSL_MARKER_READ_EXIT_OTHER}; }`
      ].join(' ')
    : 'printf unlocked'
  return [
    `manta_worktrees=${common ?? `${repo}/.git`}/worktrees;`,
    // Resolve bare, linked and separate Git directories inside the same WSL invocation.
    'if [ ! -d "$manta_worktrees" ]; then',
    `CDPATH= cd -P -- ${repo} &&`,
    'manta_common=$(unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE; git rev-parse --git-common-dir) || { printf resolve-common; exit 0; };',
    '[ -n "$manta_common" ] &&',
    'manta_worktrees=$(CDPATH= cd -P -- "$manta_common/worktrees" && pwd -P) || exit 1; fi;',
    `manta_git=${checkout}/.git &&`,
    `manta_admin=$(CDPATH= cd -P -- ${checkout} && CDPATH= cd -P -- ${quotePosixShell(gitdir)} && pwd -P) &&`,
    '[ "${manta_admin%/*}" -ef "$manta_worktrees" ] &&',
    ...VERIFY_ADMIN_BACKLINK,
    'if manta_lock=$(LC_ALL=C stat -c %F -- "$manta_admin/locked" 2>&1); then printf locked; exit 0; fi || exit 1;',
    `case "$manta_lock" in *': No such file or directory') ${unlockedBranch} ;; *) exit 1 ;; esac`
  ].join(' ')
}
