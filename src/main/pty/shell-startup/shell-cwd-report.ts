// Encode only on folder changes; re-send each prompt so a child shell's report cannot stick.
export const BASH_CWD_REPORT_BLOCK = `__manta_osc133_cwd_report() {
  if [[ -n "\${MSYSTEM:-}" && -z "\${WSL_DISTRO_NAME:-}" ]]; then
    # Virtual MSYS mounts need a native path probe; never publish them as Windows root folders.
    case "$PWD" in /[A-Za-z]|/[A-Za-z]/*|//*) ;; *) return 0 ;; esac
  fi
  if [[ "$PWD" != "\${__manta_cwd_reported-}" ]]; then
    __manta_cwd_reported=$PWD
    local LC_ALL=C __manta_e= __manta_c __manta_i
    for (( __manta_i = 0; __manta_i < \${#PWD}; __manta_i++ )); do
      __manta_c=\${PWD:__manta_i:1}
      case $__manta_c in
        [A-Za-z0-9/._~-]) __manta_e+=$__manta_c ;;
        *) builtin printf -v __manta_c '%d' "'$__manta_c"; builtin printf -v __manta_c '%%%02X' $(( __manta_c & 255 )); __manta_e+=$__manta_c ;;
      esac
    done
    if [[ -n "\${MSYSTEM:-}" && -z "\${WSL_DISTRO_NAME:-}" && "$__manta_e" != //* ]]; then
      __manta_e="/\${__manta_e:1:1}:/\${__manta_e:3}"
    fi
    __manta_cwd_encoded=$__manta_e
  fi
  builtin printf '\\033]7;file://localhost%s\\007' "\${__manta_cwd_encoded-}"
}`

export const ZSH_CWD_REPORT_BLOCK = `__manta_cwd_report() {
  builtin emulate -L zsh
  builtin setopt no_multibyte
  if [[ $PWD != \${__manta_cwd_reported-} ]]; then
    builtin typeset -g __manta_cwd_reported=$PWD
    local __manta_e= __manta_c __manta_i
    for (( __manta_i = 1; __manta_i <= $#PWD; __manta_i++ )); do
      __manta_c=$PWD[__manta_i]
      case $__manta_c in
        ([A-Za-z0-9/._~-]) __manta_e+=$__manta_c ;;
        (*) builtin printf -v __manta_c '%d' "'$__manta_c"; builtin printf -v __manta_c '%%%02X' $(( __manta_c & 255 )); __manta_e+=$__manta_c ;;
      esac
    done
    builtin typeset -g __manta_cwd_encoded=$__manta_e
  fi
  builtin printf '\\033]7;file://localhost%s\\007' "\${__manta_cwd_encoded-}"
}`
