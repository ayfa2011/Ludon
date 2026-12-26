import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Dices,
  ExternalLink,
  Moon,
  RefreshCw,
  RotateCcw,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ProfileCard } from './components/ProfileCard';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsView } from './components/SettingsView';

const LudoRoomView = React.lazy(() =>
  import('./components/LudoRoomView').then((m) => ({ default: m.LudoRoomView }))
);
import { auth, db, signInAsGuest, signInWithGoogle, signOutUser } from './firebase';
import {
  compressAvatarFile,
  createLudoRoom,
  fetchUserProfile,
  getActiveRoomCode,
  getSavedProfileCache,
  joinLudoRoom,
  leaveExistingRoomBeforeSwitch,
  saveUserProfile,
  setActiveRoomCode,
  syncMemberProfileInRoom,
  WriteTimeoutError,
} from './services/roomService';
import { LudoRoomDoc, ThemeMode, UserProfile } from './types';
import {
  applySafePwaUpdate,
  dismissPwaUpdateError,
  PwaUpdateState,
  setPwaMatchActive,
  subscribePwaUpdate,
} from './utils/pwaUpdate';
import { switchRoomSafely } from './utils/roomSwitch';

type AppTab = 'online' | 'settings';

const STORAGE_KEYS = {
  theme: 'ludo_link_theme_v1',
  sound: 'ludo_link_sound_v1',
};

function readInitialInviteCode(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room')?.trim().toUpperCase();
    if (code && /^[A-Z0-9]{6}$/.test(code)) {
      return code;
    }
  } catch {
    // Ignore URL errors
  }
  return null;
}

function LudoLinkShell() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    if (saved === 'dark' || saved === 'light') return saved;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    ) {
      return 'dark';
    }
    return 'light';
  });

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.sound);
    return saved !== 'false';
  });

  const [activeTab, setActiveTab] = useState<AppTab>('online');
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [guestAuthNeedsConsole, setGuestAuthNeedsConsole] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [needsInviteProfileSetup, setNeedsInviteProfileSetup] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickAvatar, setQuickAvatar] = useState('');
  const [quickPhotoError, setQuickPhotoError] = useState<string | null>(null);

  const [activeRoomCode, setRoomCodeState] = useState<string | null>(null);
  const [rejoinCandidate, setRejoinCandidate] = useState<string | null>(null);
  const [pendingInvite, setPendingInvite] = useState<string | null>(readInitialInviteCode);

  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [showJoinForm, setShowJoinForm] = useState(false);
  const [lobbyError, setLobbyError] = useState<string | null>(null);
  const [lobbyBusy, setLobbyBusy] = useState<'create' | 'join' | null>(null);
  const [lastLobbyAction, setLastLobbyAction] = useState<'create' | 'join' | null>(null);
  const [pwaUpdate, setPwaUpdate] = useState<PwaUpdateState>({
    updateAvailable: false,
    isUpdating: false,
    error: null,
    isMatchActive: false,
  });

  const joinInputRef = useRef<HTMLInputElement | null>(null);
  const quickPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const autoAttemptedRef = useRef(false);
  const guestBootAttemptedRef = useRef(false);
  const pendingInviteRef = useRef<string | null>(pendingInvite);
  const hasConfirmedProfileRef = useRef(false);
  const lastSavedProfileSigRef = useRef<string>('');
  const lobbyBusyRef = useRef(false);
  const pendingCreateCodeRef = useRef<string | null>(null);
  const roomBackHandlerRef = useRef<(() => 'stay' | 'exit') | null>(null);
  const guardPushedRef = useRef(false);
  const ignoreNextPopRef = useRef(false);
  const activeTabRef = useRef<AppTab>(activeTab);
  const activeRoomCodeRef = useRef<string | null>(activeRoomCode);
  const showJoinFormRef = useRef(showJoinForm);
  const joinCodeInputRef = useRef(joinCodeInput);

  useEffect(() => subscribePwaUpdate(setPwaUpdate), []);

  const handleMatchActiveChange = useCallback((active: boolean) => {
    setPwaMatchActive(active);
  }, []);

  useEffect(() => {
    pendingInviteRef.current = pendingInvite;
  }, [pendingInvite]);

  useEffect(() => {
    activeTabRef.current = activeTab;
    activeRoomCodeRef.current = activeRoomCode;
    showJoinFormRef.current = showJoinForm;
    joinCodeInputRef.current = joinCodeInput;
  }, [activeTab, activeRoomCode, showJoinForm, joinCodeInput]);

  const registerRoomBackHandler = useCallback(
    (handler: (() => 'stay' | 'exit') | null) => {
      roomBackHandlerRef.current = handler;
    },
    []
  );

  // Android / browser Back button handling via History API guard
  const hasBackableState =
    activeTab === 'settings' ||
    activeRoomCode !== null ||
    showJoinForm ||
    joinCodeInput.length > 0;

  useEffect(() => {
    try {
      if (hasBackableState && !guardPushedRef.current) {
        window.history.pushState({ ludoBack: 'guard' }, '', window.location.href);
        guardPushedRef.current = true;
      } else if (!hasBackableState && guardPushedRef.current) {
        ignoreNextPopRef.current = true;
        guardPushedRef.current = false;
        window.history.back();
      }
    } catch {
      // Ignore history API restrictions
    }
  }, [hasBackableState]);

  useEffect(() => {
    const onPopState = () => {
      if (ignoreNextPopRef.current) {
        ignoreNextPopRef.current = false;
        return;
      }
      guardPushedRef.current = false;

      if (activeTabRef.current === 'settings') {
        setActiveTab('online');
        if (activeRoomCodeRef.current) {
          try {
            window.history.pushState({ ludoBack: 'guard' }, '', window.location.href);
            guardPushedRef.current = true;
          } catch {
            // Ignore history API restrictions
          }
        }
        return;
      }

      if (activeRoomCodeRef.current) {
        const result = roomBackHandlerRef.current
          ? roomBackHandlerRef.current()
          : 'exit';
        if (result === 'stay') {
          try {
            window.history.pushState({ ludoBack: 'guard' }, '', window.location.href);
            guardPushedRef.current = true;
          } catch {
            // Ignore history API restrictions
          }
        } else {
          setRoomCodeState(null);
          setRejoinCandidate(getActiveRoomCode());
        }
        return;
      }

      if (showJoinFormRef.current || joinCodeInputRef.current.length > 0) {
        setShowJoinForm(false);
        setJoinCodeInput('');
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const formatJoinError = (
    err: unknown,
    fallback: string,
    action: 'create' | 'join' = 'join'
  ): string => {
    if (!(err instanceof Error) || !err.message) return fallback;
    try {
      const parsed = JSON.parse(err.message) as { error?: string };
      if (parsed && typeof parsed.error === 'string') {
        if (parsed.error.toLowerCase().includes('permission')) {
          return action === 'create'
            ? 'Unable to create room right now (permission check failed). Please tap Retry.'
            : 'Unable to join right now (permission check failed). Please ask the host to confirm the room is still in the lobby.';
        }
        return parsed.error;
      }
    } catch {
      // Plain error message
    }
    return err.message;
  };

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem(STORAGE_KEYS.theme, theme);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0f172a' : '#f8fafc');
    }
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.sound, String(soundEnabled));
  }, [soundEnabled]);

  const tryGuestBoot = useCallback(async () => {
    setAuthError(null);
    setGuestAuthNeedsConsole(false);
    try {
      await signInAsGuest();
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code === 'auth/operation-not-allowed' ||
        code === 'auth/admin-restricted-operation'
      ) {
        setGuestAuthNeedsConsole(true);
      } else {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to start guest session.'
        );
      }
      setAuthLoading(false);
    }
  }, []);

  // Automatically authenticate via Guest (Anonymous Auth) or existing session — zero forced login!
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setAuthUser(null);
        setProfile(null);
        setRoomCodeState(null);
        setRejoinCandidate(null);
        if (!guestBootAttemptedRef.current) {
          guestBootAttemptedRef.current = true;
          await tryGuestBoot();
          return;
        }
        setAuthLoading(false);
        return;
      }

      setAuthUser(user);
      setGuestAuthNeedsConsole(false);

      const cached = getSavedProfileCache(user.uid);
      if (cached) {
        hasConfirmedProfileRef.current = true;
        setProfile(cached);
        setNeedsInviteProfileSetup(false);
        setAuthLoading(false);
        // Refresh from server in background without blocking startup
        fetchUserProfile(user.uid)
          .then((remote) => {
            if (remote) {
              hasConfirmedProfileRef.current = true;
              lastSavedProfileSigRef.current = `${remote.uid}:${remote.displayName}:${remote.avatarData}`;
              setProfile(remote);
            }
          })
          .catch(() => {
            // Keep cached profile on transient offline/timeout
          });
        return;
      }

      // No local cache: fetch from server before deciding whether to create a new profile
      let remote: UserProfile | null = null;
      let confirmedMissing = false;
      try {
        remote = await fetchUserProfile(user.uid);
        confirmedMissing = remote === null;
      } catch {
        // Network hiccup or timeout — NEVER overwrite an unknown server profile!
        confirmedMissing = false;
      }

      if (remote) {
        hasConfirmedProfileRef.current = true;
        lastSavedProfileSigRef.current = `${remote.uid}:${remote.displayName}:${remote.avatarData}`;
        setProfile(remote);
        setNeedsInviteProfileSetup(false);
        setAuthLoading(false);
        return;
      }

      const defaultName = (
        user.displayName ||
        user.email?.split('@')[0] ||
        'Player'
      ).slice(0, 40);
      const starter: UserProfile = {
        uid: user.uid,
        displayName: defaultName,
        avatarData: '',
      };
      setProfile(starter);

      if (confirmedMissing) {
        hasConfirmedProfileRef.current = true;
        if (pendingInviteRef.current) {
          // Brand-new link recipient: ask only for quick Name + Photo and save to Firebase
          setNeedsInviteProfileSetup(true);
        } else {
          // Non-blocking background creation so startup spinner never hangs
          void saveUserProfile(starter)
            .then(() => {
              lastSavedProfileSigRef.current = `${starter.uid}:${starter.displayName}:${starter.avatarData}`;
            })
            .catch(() => {
              // Will retry cleanly when user edits profile or creates/joins a room
            });
        }
      } else {
        // Fetch failed on a device without cache; show UI without overwriting server data
        hasConfirmedProfileRef.current = false;
      }
      setAuthLoading(false);
    });
    return () => unsub();
  }, [tryGuestBoot]);

  // Handle WhatsApp direct invite link (?room=XXXXXX) or seamless disconnect rejoin
  useEffect(() => {
    if (!authUser || !profile || needsInviteProfileSetup || autoAttemptedRef.current) {
      return;
    }
    autoAttemptedRef.current = true;

    const runAutoFlow = async () => {
      if (pendingInvite) {
        if (lobbyBusyRef.current) return;
        lobbyBusyRef.current = true;
        setLobbyBusy('join');
        setLobbyError(null);
        const savedRoom = getActiveRoomCode();
        const normalizedInvite = pendingInvite.trim().toUpperCase();
        try {
          const joined = await switchRoomSafely({
            oldRoomCode: savedRoom,
            targetRoomCode: normalizedInvite,
            profile,
            enterNewRoom: () => joinLudoRoom(pendingInvite, profile),
            leaveOldRoom: (oldCode, prof, newCode) =>
              leaveExistingRoomBeforeSwitch(oldCode, prof, newCode),
            setActiveRoomCode,
          });
          setRoomCodeState(joined);
          setRejoinCandidate(joined);
          setActiveTab('online');
        } catch (err) {
          if (savedRoom) {
            setRejoinCandidate(savedRoom);
          }
          setLobbyError(formatJoinError(err, 'Unable to join invited room.'));
        } finally {
          lobbyBusyRef.current = false;
          setLobbyBusy(null);
          setPendingInvite(null);
          try {
            const url = new URL(window.location.href);
            url.searchParams.delete('room');
            window.history.replaceState(window.history.state, '', url.toString());
          } catch {
            // Ignore history API issues
          }
        }
        return;
      }

      const savedRoom = getActiveRoomCode();
      if (!savedRoom) return;
      try {
        const snap = await getDoc(doc(db, 'rooms', savedRoom));
        if (!snap.exists()) {
          setActiveRoomCode(null);
          return;
        }
        const data = snap.data() as LudoRoomDoc;
        if (data.status === 'open' && data.memberUids.includes(authUser.uid)) {
          setRejoinCandidate(savedRoom);
          setRoomCodeState(savedRoom);
        } else {
          setActiveRoomCode(null);
        }
      } catch {
        // Offline or inaccessible; keep button hidden cleanly
      }
    };

    runAutoFlow();
  }, [authUser, profile, needsInviteProfileSetup, pendingInvite]);

  const handleQuickInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || !pendingInvite || lobbyBusyRef.current) return;
    const targetRoom = pendingInvite;
    const clean = quickName.trim().slice(0, 40) || 'Player';
    const nextProfile: UserProfile = {
      uid: authUser.uid,
      displayName: clean,
      avatarData: quickAvatar,
    };
    lobbyBusyRef.current = true;
    setLobbyBusy('join');
    setLobbyError(null);
    autoAttemptedRef.current = true;
    try {
      const sig = `${nextProfile.uid}:${nextProfile.displayName}:${nextProfile.avatarData}`;
      if (lastSavedProfileSigRef.current !== sig) {
        await saveUserProfile(nextProfile);
        lastSavedProfileSigRef.current = sig;
      }
      const oldRoom = rejoinCandidate || getActiveRoomCode();
      const joined = await switchRoomSafely({
        oldRoomCode: oldRoom,
        targetRoomCode: targetRoom.trim().toUpperCase(),
        profile: nextProfile,
        enterNewRoom: () => joinLudoRoom(targetRoom, nextProfile),
        leaveOldRoom: (oldCode, prof, newCode) =>
          leaveExistingRoomBeforeSwitch(oldCode, prof, newCode),
        setActiveRoomCode,
      });
      setProfile(nextProfile);
      setNeedsInviteProfileSetup(false);
      setRoomCodeState(joined);
      setRejoinCandidate(joined);
      setPendingInvite(null);
      setActiveTab('online');
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('room');
        window.history.replaceState(window.history.state, '', url.toString());
      } catch {
        // Ignore history issues
      }
    } catch (err) {
      setLobbyError(
        formatJoinError(err, 'Unable to save profile and join room.')
      );
    } finally {
      lobbyBusyRef.current = false;
      setLobbyBusy(null);
    }
  };

  const handleQuickPhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setQuickPhotoError(null);
    try {
      const compressed = await compressAvatarFile(file);
      setQuickAvatar(compressed);
    } catch (err) {
      setQuickPhotoError(
        err instanceof Error ? err.message : 'Unable to process photo.'
      );
    }
  };

  const handleSignInGoogle = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In was cancelled or failed.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setActiveRoomCode(null);
    setRoomCodeState(null);
    setRejoinCandidate(null);
    autoAttemptedRef.current = false;
    guestBootAttemptedRef.current = false;
    await signOutUser();
  };

  const handleSaveProfile = useCallback(
    async (next: UserProfile) => {
      await saveUserProfile(next);
      hasConfirmedProfileRef.current = true;
      lastSavedProfileSigRef.current = `${next.uid}:${next.displayName}:${next.avatarData}`;
      setProfile(next);
      if (activeRoomCode) {
        await syncMemberProfileInRoom(activeRoomCode, next);
      }
    },
    [activeRoomCode]
  );

  const handleCreateLudo = async () => {
    if (!profile || lobbyBusy || lobbyBusyRef.current) return;
    lobbyBusyRef.current = true;
    setLobbyBusy('create');
    setLobbyError(null);
    setLastLobbyAction(null);
    try {
      const profileSig = `${profile.uid}:${profile.displayName}:${profile.avatarData}`;
      if (
        hasConfirmedProfileRef.current &&
        lastSavedProfileSigRef.current !== profileSig
      ) {
        await saveUserProfile(profile);
        lastSavedProfileSigRef.current = profileSig;
      }
      const oldRoom = activeRoomCode || rejoinCandidate || getActiveRoomCode();
      const code = await switchRoomSafely({
        oldRoomCode: oldRoom,
        targetRoomCode: pendingCreateCodeRef.current,
        profile,
        enterNewRoom: () =>
          createLudoRoom(profile, pendingCreateCodeRef.current ?? undefined),
        leaveOldRoom: (oldCode, prof, newCode) =>
          leaveExistingRoomBeforeSwitch(oldCode, prof, newCode),
        setActiveRoomCode,
      });
      pendingCreateCodeRef.current = null;
      setRoomCodeState(code);
      setRejoinCandidate(code);
      setActiveTab('online');
    } catch (err) {
      if (err instanceof WriteTimeoutError && err.roomCode) {
        pendingCreateCodeRef.current = err.roomCode;
      }
      setLastLobbyAction('create');
      setLobbyError(
        formatJoinError(err, 'Could not create Ludo room.', 'create')
      );
    } finally {
      lobbyBusyRef.current = false;
      setLobbyBusy(null);
    }
  };

  const runJoinLudo = async () => {
    if (!profile || lobbyBusy || lobbyBusyRef.current) return;
    lobbyBusyRef.current = true;
    pendingCreateCodeRef.current = null;
    setLobbyBusy('join');
    setLobbyError(null);
    setLastLobbyAction(null);
    try {
      const profileSig = `${profile.uid}:${profile.displayName}:${profile.avatarData}`;
      if (
        hasConfirmedProfileRef.current &&
        lastSavedProfileSigRef.current !== profileSig
      ) {
        await saveUserProfile(profile);
        lastSavedProfileSigRef.current = profileSig;
      }
      const normalizedTarget = joinCodeInput.trim().toUpperCase();
      const oldRoom = activeRoomCode || rejoinCandidate || getActiveRoomCode();
      const code = await switchRoomSafely({
        oldRoomCode: oldRoom,
        targetRoomCode: normalizedTarget,
        profile,
        enterNewRoom: () => joinLudoRoom(joinCodeInput, profile),
        leaveOldRoom: (oldCode, prof, newCode) =>
          leaveExistingRoomBeforeSwitch(oldCode, prof, newCode),
        setActiveRoomCode,
      });
      setRoomCodeState(code);
      setRejoinCandidate(code);
      setShowJoinForm(false);
      setJoinCodeInput('');
      setActiveTab('online');
    } catch (err) {
      setLastLobbyAction('join');
      setLobbyError(
        formatJoinError(err, 'Could not join that room ID.')
      );
    } finally {
      lobbyBusyRef.current = false;
      setLobbyBusy(null);
    }
  };

  const handleJoinLudo = async (e: React.FormEvent) => {
    e.preventDefault();
    await runJoinLudo();
  };

  const navItems: {
    id: AppTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'online', label: 'Ludo', icon: Users },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const headerMeta: Record<AppTab, { title: string; subtitle: string }> = {
    online: activeRoomCode
      ? {
          title: `Ludo Room ${activeRoomCode}`,
          subtitle: 'Live 2–4 player match with Home Gate rules and instant invites',
        }
      : {
          title: 'Ludo Link',
          subtitle: 'Create a Ludo room or join directly with a Room ID',
        },
    settings: {
      title: 'Settings',
      subtitle: 'Appearance, audio, native PWA install, and player profile sync',
    },
  };

  const firebaseProvidersUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`;

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Left Navigation Rail */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col justify-between border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sticky top-0 h-screen">
        <div className="space-y-8">
          <a
            href="#online"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('online');
            }}
            className="flex items-center gap-3 px-2 py-1 focus:outline-none"
          >
            <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" className="w-8 h-8 rounded-lg shrink-0" />
            <span className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
              Ludo Link
            </span>
          </a>

          <nav aria-label="Primary navigation" className="space-y-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl flex items-center gap-3 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-5 h-5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          <PWAInstallButton className="w-full" />
        </div>
      </aside>

      {/* Main App Shell Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile Compact Sticky Top App Bar (52px) */}
        <header className="lg:hidden sticky top-0 z-30 h-[52px] px-4 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 pt-safe">
          <div className="flex items-center gap-2.5 min-w-0">
            <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" className="w-7 h-7 rounded-lg shrink-0" />
            <span className="font-display text-base font-bold text-slate-900 dark:text-white truncate">
              {headerMeta[activeTab].title}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label="Toggle theme"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Desktop Workspace Header */}
        <header className="hidden lg:flex items-center justify-between gap-8 px-8 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md sticky top-0 z-20">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-900 dark:text-white truncate">
              {headerMeta[activeTab].title}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {headerMeta[activeTab].subtitle}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label="Toggle theme"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Body */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 pb-24 lg:pb-10">
          {activeTab === 'online' && (
            <>
              {authLoading ? (
                <div className="max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
                  <div className="w-8 h-8 mx-auto rounded-full border-2 border-emerald-600 border-t-transparent animate-spin" />
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    {pendingInvite
                      ? `Connecting directly to Room ${pendingInvite}...`
                      : 'Preparing Ludo Link...'}
                  </p>
                </div>
              ) : !authUser || !profile ? (
                <div className="max-w-lg mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center space-y-5">
                  <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
                    <Dices className="w-8 h-8" />
                  </div>

                  {guestAuthNeedsConsole ? (
                    <div className="space-y-3 text-left">
                      <h2 className="text-xl font-bold text-slate-900 dark:text-white text-center">
                        Enable No-Login Guest Access
                      </h2>
                      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                        To let link recipients join directly without Google Sign-In and save their profile in Firebase, enable <strong>Anonymous</strong> sign-in once in your Firebase Console:
                      </p>
                      <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 bg-slate-50 dark:bg-slate-800/70 rounded-xl p-4 border border-slate-200 dark:border-slate-700">
                        <li>1. Open Firebase Authentication Sign-in Providers.</li>
                        <li>2. Click <strong>Add new provider</strong> &rarr; <strong>Anonymous</strong>.</li>
                        <li>3. Toggle <strong>Enable</strong> ON and click <strong>Save</strong>.</li>
                      </ol>
                      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                        <a
                          href={firebaseProvidersUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                        >
                          <span>Open Firebase Auth Providers</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={tryGuestBoot}
                          className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          Retry Direct Join
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                        {pendingInvite ? `Join Ludo Room ${pendingInvite}` : 'Ludo Link'}
                      </h2>
                      <p className="text-sm text-slate-600 dark:text-slate-300">
                        Tap below to connect and enter the game.
                      </p>
                    </div>
                  )}

                  {authError && (
                    <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                      {authError}
                    </p>
                  )}

                  <div className="flex flex-col items-center gap-3 pt-1">
                    <button
                      type="button"
                      disabled={signingIn}
                      onClick={handleSignInGoogle}
                      className="min-h-[48px] px-6 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-sm font-semibold inline-flex items-center justify-center gap-3 shadow-xs transition-colors whitespace-nowrap"
                    >
                      <svg viewBox="0 0 24 24" className="w-5 h-5 shrink-0" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                        />
                      </svg>
                      <span>{signingIn ? 'Signing in...' : 'Sign in with Google'}</span>
                    </button>
                  </div>
                </div>
              ) : needsInviteProfileSetup && pendingInvite ? (
                /* Zero-Login Direct Invite Setup: Name + Photo -> Save in Firebase -> Enter Room */
                <div className="max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7 space-y-5">
                  <div className="text-center space-y-1.5">
                    <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 font-mono-tabular">
                      DIRECT INVITE · ROOM {pendingInvite}
                    </div>
                    <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                      Enter Your Name &amp; Photo
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      No login needed. Your profile is saved automatically so you can join straight in.
                    </p>
                  </div>

                  <form onSubmit={handleQuickInviteSubmit} className="space-y-5">
                    <div className="flex flex-col items-center gap-3">
                      <div className="relative">
                        {quickAvatar ? (
                          <img
                            src={quickAvatar}
                            alt="Player avatar"
                            className="w-20 h-20 rounded-2xl object-cover border border-slate-200 dark:border-slate-700"
                          />
                        ) : (
                          <div className="w-20 h-20 rounded-2xl bg-slate-900 dark:bg-emerald-700 text-white font-display text-2xl font-bold flex items-center justify-center">
                            {(quickName.trim()[0] || 'P').toUpperCase()}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => quickPhotoInputRef.current?.click()}
                          aria-label="Add profile photo"
                          className="absolute -bottom-2 -right-2 w-8 h-8 rounded-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 flex items-center justify-center shadow-sm"
                        >
                          <Camera className="w-4 h-4" />
                        </button>
                        <input
                          ref={quickPhotoInputRef}
                          type="file"
                          accept="image/*"
                          onChange={handleQuickPhotoChange}
                          className="hidden"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => quickPhotoInputRef.current?.click()}
                        className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                      >
                        {quickAvatar ? 'Change Photo' : 'Add Photo (Optional)'}
                      </button>

                      {quickPhotoError && (
                        <p className="text-xs text-rose-600 dark:text-rose-400">
                          {quickPhotoError}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="quick-player-name"
                        className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
                      >
                        Player Name
                      </label>
                      <input
                        id="quick-player-name"
                        type="text"
                        required
                        maxLength={40}
                        value={quickName}
                        onChange={(e) => setQuickName(e.target.value)}
                        placeholder="Enter your name"
                        className="min-h-[48px] w-full px-4 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>

                    {lobbyError && (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                        {lobbyError}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={lobbyBusy !== null}
                      className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <span>
                        {lobbyBusy === 'join'
                          ? `Joining ${pendingInvite}...`
                          : lobbyError
                          ? `Retry Join ${pendingInvite}`
                          : `Join Room ${pendingInvite}`}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setNeedsInviteProfileSetup(false);
                        setPendingInvite(null);
                      }}
                      className="w-full min-h-[40px] text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                    >
                      Go to Home Lobby instead
                    </button>
                  </form>
                </div>
              ) : activeRoomCode ? null : (
                <div className="space-y-6">
                  {/* Saved Player Profile (Name + Photo Upload/Change — Saved in Firebase) */}
                  <ProfileCard
                    profile={profile}
                    onSaveProfile={handleSaveProfile}
                  />

                  {/* Rejoin Banner if player disconnected or backed out of an active room */}
                  {rejoinCandidate && (
                    <section className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="text-sm text-slate-900 dark:text-white">
                        You are still in room{' '}
                        <span className="font-mono-tabular font-bold">
                          {rejoinCandidate}
                        </span>
                        .
                      </div>
                      <button
                        type="button"
                        onClick={() => setRoomCodeState(rejoinCandidate)}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <RotateCcw className="w-4 h-4" />
                        <span>Rejoin Room {rejoinCandidate}</span>
                      </button>
                    </section>
                  )}

                  {lobbyError && (
                    <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 flex items-center justify-between gap-3">
                      <span className="text-xs font-medium text-rose-700 dark:text-rose-300">
                        {lobbyError}
                      </span>
                      {lobbyBusy === null && lastLobbyAction && (
                        <button
                          type="button"
                          onClick={() => {
                            if (lastLobbyAction === 'create') {
                              void handleCreateLudo();
                            } else {
                              void runJoinLudo();
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}

                  {/* Primary Open Screen: Minimalist Logo Buttons for Create Ludo & Join Ludo */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3.5">
                      {/* Create Ludo Logo Button */}
                      <button
                        type="button"
                        disabled={lobbyBusy !== null}
                        onClick={handleCreateLudo}
                        className="group rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-400 dark:hover:border-slate-600 hover:bg-slate-50/70 dark:hover:bg-slate-800/70 disabled:opacity-50 p-5 sm:p-6 flex flex-col items-center justify-center gap-3 active:scale-[0.98] transition-all cursor-pointer"
                      >
                        <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-slate-900 dark:bg-emerald-600 text-white flex items-center justify-center transition-transform duration-150 group-hover:scale-105">
                          <svg viewBox="0 0 48 48" className="w-9 h-9" fill="none" aria-hidden="true">
                            {/* Minimal 4-quadrant Ludo board icon */}
                            <rect x="6" y="6" width="16" height="16" rx="4" stroke="currentColor" strokeWidth="2.5" />
                            <rect x="26" y="6" width="16" height="16" rx="4" stroke="currentColor" strokeWidth="2.5" opacity="0.55" />
                            <rect x="6" y="26" width="16" height="16" rx="4" stroke="currentColor" strokeWidth="2.5" opacity="0.55" />
                            <rect x="26" y="26" width="16" height="16" rx="4" stroke="currentColor" strokeWidth="2.5" />
                            <circle cx="24" cy="24" r="7.5" fill="currentColor" />
                            <path
                              d="M24 20.5v7M20.5 24h7"
                              stroke="#0f172a"
                              strokeWidth="2.4"
                              strokeLinecap="round"
                            />
                          </svg>
                        </div>
                        <span className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight whitespace-nowrap">
                          {lobbyBusy === 'create' ? 'Creating...' : 'Create Ludo'}
                        </span>
                      </button>

                      {/* Join Ludo Logo Button */}
                      <button
                        type="button"
                        disabled={lobbyBusy !== null}
                        onClick={() => {
                          setShowJoinForm(true);
                          setLobbyError(null);
                          window.setTimeout(() => joinInputRef.current?.focus(), 60);
                        }}
                        className={`group rounded-2xl border bg-white dark:bg-slate-900 hover:bg-slate-50/70 dark:hover:bg-slate-800/70 disabled:opacity-50 p-5 sm:p-6 flex flex-col items-center justify-center gap-3 active:scale-[0.98] transition-all cursor-pointer ${
                          showJoinForm
                            ? 'border-slate-900 dark:border-emerald-500 ring-1 ring-slate-900/15 dark:ring-emerald-500/25'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600'
                        }`}
                      >
                        <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-200/80 dark:border-slate-700 flex items-center justify-center transition-transform duration-150 group-hover:scale-105">
                          <svg viewBox="0 0 48 48" className="w-9 h-9" fill="none" aria-hidden="true">
                            {/* Minimal die + entry arrow */}
                            <rect x="7" y="8" width="26" height="26" rx="6" stroke="currentColor" strokeWidth="2.5" />
                            <circle cx="15" cy="16" r="2.2" fill="currentColor" />
                            <circle cx="25" cy="16" r="2.2" fill="currentColor" />
                            <circle cx="20" cy="21" r="2.2" fill="#10b981" />
                            <circle cx="15" cy="26" r="2.2" fill="currentColor" />
                            <circle cx="25" cy="26" r="2.2" fill="currentColor" />
                            <circle cx="34" cy="34" r="9" className="fill-slate-900 dark:fill-emerald-600" />
                            <path
                              d="M30.5 34h7M34.5 31l3 3-3 3"
                              stroke="#ffffff"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </div>
                        <span className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight whitespace-nowrap">
                          Join Ludo
                        </span>
                      </button>
                    </div>

                    {(showJoinForm || joinCodeInput.length > 0) && (
                      <form
                        onSubmit={handleJoinLudo}
                        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 flex items-center gap-2"
                      >
                        <input
                          ref={joinInputRef}
                          id="room-id-input"
                          type="text"
                          maxLength={6}
                          value={joinCodeInput}
                          onChange={(e) =>
                            setJoinCodeInput(e.target.value.toUpperCase())
                          }
                          placeholder="Room Code (e.g. K7M9P2)"
                          aria-label="Enter 6-character Room ID"
                          className="min-h-[42px] flex-1 min-w-0 px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono-tabular font-bold uppercase tracking-widest text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-emerald-600"
                        />
                        <button
                          type="submit"
                          disabled={
                            lobbyBusy !== null ||
                            joinCodeInput.trim().length !== 6
                          }
                          className="min-h-[42px] px-4 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <span>{lobbyBusy === 'join' ? 'Joining...' : 'Join'}</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {!authLoading &&
            authUser &&
            profile &&
            !needsInviteProfileSetup &&
            activeRoomCode && (
              <div className={activeTab === 'online' ? '' : 'hidden'}>
                <Suspense
                  fallback={
                    <div className="max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
                      <div className="w-8 h-8 mx-auto rounded-full border-2 border-emerald-600 border-t-transparent animate-spin" />
                      <p className="text-sm text-slate-600 dark:text-slate-300">
                        Loading room{' '}
                        <span className="font-mono-tabular font-bold">
                          {activeRoomCode}
                        </span>
                        ...
                      </p>
                    </div>
                  }
                >
                  <LudoRoomView
                    roomCode={activeRoomCode}
                    currentUser={profile}
                    soundEnabled={soundEnabled}
                    onToggleSound={() => setSoundEnabled((prev) => !prev)}
                    onUpdateProfile={handleSaveProfile}
                    onExitRoom={() => {
                      setRoomCodeState(null);
                      setRejoinCandidate(getActiveRoomCode());
                    }}
                    onRegisterBackHandler={registerRoomBackHandler}
                    onMatchActiveChange={handleMatchActiveChange}
                  />
                </Suspense>
              </div>
            )}

          {activeTab === 'settings' && (
            <SettingsView
              theme={theme}
              onChangeTheme={setTheme}
              soundEnabled={soundEnabled}
              onChangeSound={setSoundEnabled}
              userEmail={authUser?.email ?? null}
              isAnonymous={Boolean(authUser?.isAnonymous)}
              profile={profile}
              onConnectGoogle={handleSignInGoogle}
              onSignOut={handleSignOut}
            />
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar (60px) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe select-none"
      >
        <div className="grid grid-cols-2 items-center h-[60px]">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[44px] h-full flex flex-col items-center justify-center gap-0.5 transition-all active:scale-95 ${
                  active
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className={`w-[22px] h-[22px] transition-transform duration-150 ${active ? 'stroke-[2.25] scale-105' : ''}`} />
                <span className="text-[11px] font-medium tracking-tight whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {(pwaUpdate.updateAvailable || pwaUpdate.error) && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-6 right-4 z-50 max-w-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3.5 py-2.5 shadow-lg flex items-center gap-2.5 text-xs"
        >
          <RefreshCw
            className={`w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 ${
              pwaUpdate.isUpdating ? 'animate-spin' : ''
            }`}
          />
          <div className="min-w-0 flex-1">
            {pwaUpdate.error ? (
              <span className="text-rose-600 dark:text-rose-400 font-medium">
                {pwaUpdate.error}
              </span>
            ) : pwaUpdate.isMatchActive ? (
              <span className="text-slate-700 dark:text-slate-200 font-medium">
                Update ready — apply after match finishes
              </span>
            ) : (
              <span className="text-slate-700 dark:text-slate-200 font-medium">
                New version ready
              </span>
            )}
          </div>
          {!pwaUpdate.isMatchActive && pwaUpdate.updateAvailable && !pwaUpdate.error && (
            <button
              type="button"
              disabled={pwaUpdate.isUpdating}
              onClick={() => void applySafePwaUpdate()}
              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold whitespace-nowrap cursor-pointer"
            >
              {pwaUpdate.isUpdating ? 'Updating...' : 'Update'}
            </button>
          )}
          {pwaUpdate.error && (
            <button
              type="button"
              onClick={dismissPwaUpdateError}
              aria-label="Dismiss update message"
              className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <LudoLinkShell />
    </ErrorBoundary>
  );
}
