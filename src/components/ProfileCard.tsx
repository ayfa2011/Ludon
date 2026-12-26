import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, Edit3 } from 'lucide-react';
import { compressAvatarFile } from '../services/roomService';
import { UserProfile } from '../types';

interface ProfileCardProps {
  profile: UserProfile;
  onSaveProfile: (next: UserProfile) => Promise<void>;
}

export const ProfileCard: React.FC<ProfileCardProps> = ({
  profile,
  onSaveProfile,
}) => {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(profile.displayName);
  const [avatar, setAvatar] = useState(profile.avatarData);
  const [saving, setSaving] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [lastFailedSave, setLastFailedSave] = useState<UserProfile | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editing) {
      setName(profile.displayName);
    }
    setAvatar(profile.avatarData);
  }, [profile.displayName, profile.avatarData, editing]);

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoError(null);
    setLastFailedSave(null);
    let pendingProfile: UserProfile | null = null;
    try {
      const compressed = await compressAvatarFile(file);
      setAvatar(compressed);
      if (!editing) {
        pendingProfile = {
          ...profile,
          displayName: name.trim() || profile.displayName,
          avatarData: compressed,
        };
        setSaving(true);
        await onSaveProfile(pendingProfile);
        setLastFailedSave(null);
      }
    } catch (err) {
      if (pendingProfile) {
        setLastFailedSave(pendingProfile);
      }
      setPhotoError(
        err instanceof Error ? err.message : 'Unable to save photo.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    const nextProfile: UserProfile = {
      ...profile,
      displayName: clean.slice(0, 40),
      avatarData: avatar,
    };
    setSaving(true);
    setPhotoError(null);
    setLastFailedSave(null);
    try {
      await onSaveProfile(nextProfile);
      setEditing(false);
    } catch (err) {
      setLastFailedSave(nextProfile);
      setPhotoError(
        err instanceof Error ? err.message : 'Unable to save profile.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRetrySave = async () => {
    if (!lastFailedSave || saving) return;
    setSaving(true);
    setPhotoError(null);
    try {
      await onSaveProfile(lastFailedSave);
      setLastFailedSave(null);
      setEditing(false);
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : 'Unable to save profile.'
      );
    } finally {
      setSaving(false);
    }
  };

  const initial = (profile.displayName[0] || 'P').toUpperCase();

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <div className="relative shrink-0">
            {avatar ? (
              <img
                src={avatar}
                alt={profile.displayName}
                className="w-14 h-14 rounded-2xl object-cover border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="w-14 h-14 rounded-2xl bg-slate-900 dark:bg-emerald-700 text-white font-display text-xl font-bold flex items-center justify-center">
                {initial}
              </div>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Change profile photo"
              className="absolute -bottom-1.5 -right-1.5 w-7 h-7 rounded-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 flex items-center justify-center shadow-xs hover:bg-slate-50 dark:hover:bg-slate-700"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoChange}
              className="hidden"
            />
          </div>

          {!editing ? (
            <div className="min-w-0">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Saved Player Profile
              </div>
              <div className="mt-0.5 text-base font-bold text-slate-900 dark:text-white truncate">
                {profile.displayName}
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex items-center gap-2 flex-1">
              <input
                type="text"
                maxLength={40}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your player name"
                className="min-h-[44px] w-full max-w-xs px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" />
                <span>{saving ? 'Saving...' : photoError ? 'Retry' : 'Save'}</span>
              </button>
            </form>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            <span>Change Photo</span>
          </button>
          {!editing && (
            <button
              type="button"
              onClick={() => {
                setName(profile.displayName);
                setPhotoError(null);
                setLastFailedSave(null);
                setEditing(true);
              }}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Edit3 className="w-4 h-4" />
              <span>Edit Name</span>
            </button>
          )}
        </div>
      </div>

      {photoError && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-rose-600 dark:text-rose-400">
            {photoError}
          </p>
          {lastFailedSave && !saving && (
            <button
              type="button"
              onClick={handleRetrySave}
              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
};
