# Bots: Google

Google commands (Gmail, Calendar, Drive, Docs, Sheets, Contacts) act **as your owner**, like `MANTA linear`.

## Commands

<!-- oxfmt-ignore -->
| Job | Command |
| --- | --- |
| Check Google status and enabled services | `MANTA google status`; off until your owner turns it on (`MANTA bot connectors --offer google` asks), then works as your owner |
| Connect Google when your owner asks | `MANTA bot connectors --offer google`: shows a Connect card using the Google already set up on this computer |
| Show or change default Google account | `MANTA google default` / `MANTA google default <email>` (one of the connected accounts) |
| Set up Google from scratch (setup card asked, or `--offer google` says Google isn't set up here) | `MANTA skills get manta-cli --reference google-setup` first, then `MANTA bot google-setup show` |
| Search or read Gmail | `MANTA gmail search "<Gmail search>"`, then `MANTA gmail read <gmail:thread:…>` (`--offset` pages long threads; `--download <gmail:att:…>` saves attachments) |
| Draft, reply to, or forward Gmail | `MANTA gmail draft --to <email> --subject '<text>' --body-file -` (`--reply-to <gmail:msg:…> [--reply-all]`, `--forward <msg>`, `--draft <ref>` to revise after feedback) |
| Send Gmail | `MANTA gmail send <gmail:draft:…>` only when the person asked you to send it; otherwise leave the draft for your owner. Automations draft unless told to send. |
| Archive, mark read, or label Gmail | `MANTA gmail archive\|mark-read <refs>`, `MANTA gmail label <refs> --add <label> --remove <label>` |
| Read Calendar | `MANTA calendar list [--from <day> --to <day>]`, `MANTA calendar get <ref>`, `--calendars` lists shared ones (times use the calendar's zone shown after "Now:") |
| Find a time and book a meeting | `MANTA calendar suggest-time --with <emails> --duration 30m`, then `MANTA calendar create --title '...' --start <time> --with ...` (`--meet` only when asked; guests are emailed unless `--no-notify`) |
| Move, cancel, or answer a Calendar event | `MANTA calendar update <ref> --start <time>` (`--start <day> --all-day` makes it all-day), `MANTA calendar delete <ref>`, `MANTA calendar respond <ref> accept\|decline\|maybe` (one occurrence unless `--series`) |
| Find someone's email by name | `MANTA contacts find '<name>'` (with several matches, ask which one) |
| Find, read, or download Drive files | `MANTA drive search '<words>' [--in <folder>]`, `MANTA drive list <folder>`, `MANTA drive read <file>` (Docs, Sheets, Slides, and PDFs as text), `MANTA drive read --download <file>` saves it |
| Upload, file, or share Drive files | `MANTA drive upload <path> [--folder <folder>] [--convert]`, `MANTA drive mkdir '<name>'`, `MANTA drive move <file> <folder>`, `MANTA drive share <file> --with <emails> --role reader\|commenter\|writer` |
| Read or create a Google Doc | `MANTA docs read <doc>` (includes comments and pending suggestions), `MANTA docs create '<title>' --body-file <md>`, `MANTA docs append <doc> --body-file <md>` |
| Proofread, edit, or comment on a Google Doc | `MANTA docs replace <doc> --pairs-file - --suggest` with `[{"old":"exact text","new":"fix"}]` so your owner accepts or rejects each fix (copy `old` verbatim from `docs read`); `MANTA docs comment <doc> --on '<exact quote>' --body '<text>'` notes without editing |
| Read or write a Google Sheet | `MANTA sheets read <sheet> [--tab '<name>'] [--range A1:F50]`, `MANTA sheets write\|append <sheet> --values '[[...]]'`, `MANTA sheets upsert <sheet> --key <column> --values ...`, `MANTA sheets create '<title>'` |

## Attribution

When someone other than your owner asked, `MANTA gmail draft`, `MANTA calendar create`, and `MANTA docs comment` automatically end what you write with `"asked by <name> via <you>"`, and `MANTA drive share` puts it in the invite email.
