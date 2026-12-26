import React from 'react';
import {
  CheckCircle2,
  LogOut,
  Moon,
  Smartphone,
  Sun,
  UserCheck,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { ThemeMode, UserProfile } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsViewProps {
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  soundEnabled: boolean;
  onChangeSound: (enabled: boolean) => void;
  userEmail: string | null;
  isAnonymous: boolean;
  profile: UserProfile | null;
  onConnectGoogle: () => void;
  onSignOut: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  theme,
  onChangeTheme,
  soundEnabled,
  onChangeSound,
  userEmail,
  isAnonymous,
  profile,
  onConnectGoogle,
  onSignOut,
}) => {
  const { isInstalled, isInstallable, isIOS } = usePWAInstall();
  const isOnline = useOnlineStatus();

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Appearance Settings */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-emerald-700 dark:text-emerald-400">
            {theme === 'dark' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Appearance
            </h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Switch between crisp Daylight and Night surfaces.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
          <button
            type="button"
            onClick={() => onChangeTheme('light')}
            className={`min-h-[44px] rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
              theme === 'light'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Sun className="w-4 h-4" />
            <span>Light</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeTheme('dark')}
            className={`min-h-[44px] rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
              theme === 'dark'
                ? 'bg-slate-900 text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Moon className="w-4 h-4" />
            <span>Dark</span>
          </button>
        </div>
      </section>

      {/* Audio Settings */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-emerald-700 dark:text-emerald-400">
            {soundEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Game Audio
            </h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Synthesized dice rolls, captures, reactions, and victory fanfares.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
          <button
            type="button"
            onClick={() => onChangeSound(true)}
            className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              soundEnabled
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Sound On
          </button>
          <button
            type="button"
            onClick={() => onChangeSound(false)}
            className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              !soundEnabled
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Muted
          </button>
        </div>
      </section>

      {/* Native App & Offline Status */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-emerald-700 dark:text-emerald-400">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Native App (PWA)
            </h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Install Ludo Link on Android, iOS, or Desktop for a full-screen app experience.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-200">
            <CheckCircle2
              className={`w-4 h-4 shrink-0 ${
                isInstalled ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'
              }`}
            />
            <span>
              {isInstalled ? 'Installed as standalone app' : 'Running in web browser'}
            </span>
          </div>

          <div className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-200">
            {isOnline ? (
              <Wifi className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
            ) : (
              <WifiOff className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            )}
            <span>
              {isOnline ? 'Online — multiplayer rooms synced' : 'Offline — reconnect to sync rooms'}
            </span>
          </div>

          <div className="pt-2">
            <PWAInstallButton />
            {!isInstalled && !isInstallable && !isIOS && (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Use Chrome or Edge&apos;s address-bar install icon, or Safari Share &rarr; Add to Home Screen.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Account */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-emerald-700 dark:text-emerald-400">
            <UserCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Player Profile &amp; Sync
            </h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 truncate">
              {profile
                ? isAnonymous
                  ? `Direct Guest Profile: ${profile.displayName} (Saved in Firebase)`
                  : `Signed in as ${profile.displayName}${userEmail ? ` (${userEmail})` : ''}`
                : 'Your player name and photo save automatically to Firebase.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {profile && isAnonymous && (
            <button
              type="button"
              onClick={onConnectGoogle}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
            >
              <span>Sync with Google (Optional)</span>
            </button>
          )}

          {profile && !isAnonymous && (
            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap w-fit"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          )}
        </div>
      </section>
    </div>
  );
};
