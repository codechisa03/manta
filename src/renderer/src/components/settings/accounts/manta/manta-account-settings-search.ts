import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'

export const getMantaAccountSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.mantaAccount.account', 'Manta account'),
    description: translate(
      'auto.components.settings.mantaAccount.searchDescription',
      'Sign in or out of the account used by Artifacts and Manta Relay.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.mantaAccount.keywordAccount', 'account'],
      ['auto.components.settings.mantaAccount.keywordLogin', 'login'],
      ['auto.components.settings.mantaAccount.keywordLogout', 'logout'],
      ['auto.components.settings.mantaAccount.keywordSignIn', 'sign in'],
      ['auto.components.settings.mantaAccount.keywordSignOut', 'sign out'],
      ['auto.components.settings.mantaAccount.keywordRelay', 'relay'],
      ['auto.components.settings.mantaAccount.keywordCloud', 'cloud']
    ])
  }
])
