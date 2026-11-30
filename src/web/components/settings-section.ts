import type { AppStateResponse, SettingsResponse } from '../../shared/types';

/** What a section of the settings page gets. */
export interface SettingsSectionProps {
  settings: SettingsResponse;
  appState: AppStateResponse;
}
