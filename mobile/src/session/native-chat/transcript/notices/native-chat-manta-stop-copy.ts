import type { NativeChatMantaStopSay } from '../../../../../../src/shared/native-chat/transcript/continuation/native-chat-manta-stop-words'
import type { Translate } from '../../../../i18n/mobile-i18n'

export function nativeChatMantaStopSay(t: Translate): NativeChatMantaStopSay {
  return (id, machine) => {
    const copy = {
      update: () =>
        t(
          'chat.mantaStop.update',
          'Manta on {{machine}} restarted for an update while this response was in progress.',
          { machine }
        ),
      quit: () =>
        t(
          'chat.mantaStop.quit',
          'Manta on {{machine}} was closed while this response was in progress.',
          { machine }
        ),
      crash: () =>
        t(
          'chat.mantaStop.crash',
          'Manta on {{machine}} stopped unexpectedly while this response was in progress.',
          { machine }
        ),
      reboot: () =>
        t('chat.mantaStop.reboot', '{{machine}} restarted while this response was in progress.', {
          machine
        }),
      rebootUnnamed: () =>
        t(
          'chat.mantaStop.rebootUnnamed',
          'The remote server restarted while this response was in progress.'
        ),
      remote: () =>
        t(
          'chat.mantaStop.remote',
          'Manta on {{machine}} stopped while this response was in progress.',
          { machine }
        ),
      canContinue: () => t('chat.mantaStop.canContinue', 'You can continue in this conversation.'),
      unnamedServer: () => t('chat.mantaStop.unnamedServer', 'the remote server')
    }
    return copy[id]()
  }
}
