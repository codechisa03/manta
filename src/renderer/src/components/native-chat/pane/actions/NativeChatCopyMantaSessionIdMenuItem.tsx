import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { beginAsyncClipboardCopy, copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { useTranslate } from '@/i18n/use-translate'

export type CopyMantaIdMenuItemCopy = {
  label: string
  tooltip: string
  copied: string
  failed: string
}

// Module level: React Compiler can't lower try/catch/finally inside a component.
async function copyMantaId(
  resolveMantaSessionId: () => Promise<string | null>,
  copy: CopyMantaIdMenuItemCopy,
  onSettled: (() => void) | undefined
): Promise<void> {
  const isCurrent = beginAsyncClipboardCopy()
  try {
    const mantaSessionId = await resolveMantaSessionId()
    if (!isCurrent()) {
      return
    }
    if (mantaSessionId) {
      await copyClipboardText({
        text: mantaSessionId,
        successMessage: copy.copied,
        failureMessage: copy.failed
      })
    } else {
      toast.error(copy.failed)
    }
  } catch {
    if (isCurrent()) {
      toast.error(copy.failed)
    }
  } finally {
    onSettled?.()
  }
}

/** Copies an Manta id the host resolves at click, `manta_session_id:<id>`; null resolves as a failure. */
export function CopyMantaIdMenuItem({
  resolveMantaSessionId,
  copy,
  icon,
  onSettled
}: {
  resolveMantaSessionId: () => Promise<string | null>
  copy: CopyMantaIdMenuItemCopy
  icon?: React.ReactNode
  onSettled?: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem onSelect={() => void copyMantaId(resolveMantaSessionId, copy, onSettled)}>
          {icon}
          {copy.label}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[220px]">
        {copy.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** Copies the chat's Manta session ID from the host: `manta_session_id:<root>`, which `/clear` keeps. */
export function NativeChatCopyMantaSessionIdMenuItem({
  resolveMantaSessionId,
  icon
}: {
  resolveMantaSessionId: () => Promise<string | null>
  icon?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CopyMantaIdMenuItem
      resolveMantaSessionId={resolveMantaSessionId}
      icon={icon}
      copy={{
        label: t('components.native-chat.contextMenu.copyMantaSessionId', 'Copy Manta Session ID'),
        tooltip: t(
          'components.native-chat.contextMenu.mantaSessionIdTooltip',
          "Manta's ID for this chat, separate from the agent CLI's own session ID. Agents use it to refer to each other through Manta."
        ),
        copied: t(
          'components.native-chat.contextMenu.mantaSessionIdCopied',
          'Manta session ID copied'
        ),
        failed: t(
          'components.native-chat.contextMenu.mantaSessionIdCopyFailed',
          'Unable to copy Manta session ID'
        )
      }}
    />
  )
}
