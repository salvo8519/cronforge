import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { RoleItem } from '../types';
import { AccessStateCard, PageHeader, SectionCard, type PageLoadError } from '../components/ui/PageHeader';
import { ConfirmModal, RightDrawer } from '../components/ui/RightDrawer';
import { useToast } from '../components/ui/ToastContext';

interface RolesResponse {
  roles: RoleItem[];
  allPermissions: string[];
}

const DOMAIN_LABELS: Record<string, { it: string; en: string }> = {
  jobs: { it: 'Job', en: 'Jobs' },
  runs: { it: 'Esecuzioni e log', en: 'Executions and logs' },
  dlq: { it: 'Fallimenti', en: 'Failures' },
  secrets: { it: 'Segreti', en: 'Secrets' },
  webhooks: { it: 'Notifiche', en: 'Notifications' },
  apikeys: { it: 'API', en: 'API' },
  users: { it: 'Utenti e ruoli', en: 'Users and roles' },
  security: { it: 'Sicurezza', en: 'Security' },
  audit: { it: 'Audit log', en: 'Audit log' },
};

function slugifyRoleId(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function setsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

export function RolesMatrixPage({
  canWrite,
  onRolesChanged,
}: {
  canWrite: boolean;
  onRolesChanged?: () => void;
}) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();

  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [allPermissions, setAllPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<PageLoadError | null>(null);

  // Staged permission edits by roleId for fast interactive matrix editing
  const [draftPerms, setDraftPerms] = useState<Record<string, string[]>>({});
  const [savingMatrix, setSavingMatrix] = useState(false);

  // Create / Edit Role drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const [formName, setFormName] = useState('');
  const [formId, setFormId] = useState('');
  const [idManuallyEdited, setIdManuallyEdited] = useState(false);
  const [formDescription, setFormDescription] = useState('');
  const [formPerms, setFormPerms] = useState<string[]>([]);
  const [savingRole, setSavingRole] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<RoleItem | null>(null);

  const loadRoles = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<RolesResponse>('/api/v1/roles');
      setRoles(res.roles);
      setAllPermissions(res.allPermissions);
      setDraftPerms({});
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load roles & permissions';
      setLoadError({
        status: err instanceof ApiError ? err.status : undefined,
        code: err instanceof ApiError ? err.code : undefined,
        message: msg,
      });
      pushToast('error', msg);
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const permissionGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const perm of allPermissions) {
      const domain = perm.split(':')[0] || 'other';
      const list = groups.get(domain) ?? [];
      list.push(perm);
      groups.set(domain, list);
    }
    return Array.from(groups.entries()).map(([domain, perms]) => ({
      domain,
      label: DOMAIN_LABELS[domain]?.[lang] ?? domain,
      perms,
    }));
  }, [allPermissions, lang]);

  const getEffectivePerms = useCallback(
    (role: RoleItem): string[] => draftPerms[role.id] ?? role.permissions,
    [draftPerms]
  );

  const dirtyRoleIds = useMemo(() => {
    return roles
      .filter((r) => {
        const staged = draftPerms[r.id];
        return staged !== undefined && !setsEqual(staged, r.permissions);
      })
      .map((r) => r.id);
  }, [roles, draftPerms]);

  const toggleMatrixCell = (role: RoleItem, perm: string) => {
    if (!canWrite || role.id === 'platform_admin') return;
    setDraftPerms((prev) => {
      const current = prev[role.id] ?? role.permissions;
      const has = current.includes(perm);
      const next = has ? current.filter((p) => p !== perm) : [...current, perm];
      if (setsEqual(next, role.permissions)) {
        const copy = { ...prev };
        delete copy[role.id];
        return copy;
      }
      return { ...prev, [role.id]: next };
    });
  };

  const handleSaveMatrix = async () => {
    if (dirtyRoleIds.length === 0) return;
    setSavingMatrix(true);
    try {
      for (const roleId of dirtyRoleIds) {
        const perms = draftPerms[roleId] ?? [];
        await apiRequest(`/api/v1/roles/${encodeURIComponent(roleId)}`, {
          method: 'PATCH',
          body: { permissions: perms },
        });
      }
      pushToast(
        'success',
        lang === 'it'
          ? `Matrice aggiornata per ${dirtyRoleIds.length} ${dirtyRoleIds.length === 1 ? 'ruolo' : 'ruoli'}`
          : `Permission matrix saved for ${dirtyRoleIds.length} ${dirtyRoleIds.length === 1 ? 'role' : 'roles'}`
      );
      await loadRoles();
      onRolesChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save permission matrix');
    } finally {
      setSavingMatrix(false);
    }
  };

  const openCreateDrawer = () => {
    setEditingRole(null);
    setFormName('');
    setFormId('');
    setIdManuallyEdited(false);
    setFormDescription('');
    setFormPerms(['jobs:read', 'runs:read']);
    setDrawerOpen(true);
  };

  const openEditDrawer = (role: RoleItem) => {
    setEditingRole(role);
    setFormName(role.name);
    setFormId(role.id);
    setIdManuallyEdited(true);
    setFormDescription(role.description);
    setFormPerms([...getEffectivePerms(role)]);
    setDrawerOpen(true);
  };

  const handleSaveRoleDrawer = async () => {
    setSavingRole(true);
    try {
      if (editingRole) {
        const payload: { name: string; description: string; permissions?: string[] } = {
          name: formName.trim(),
          description: formDescription.trim(),
        };
        if (editingRole.id !== 'platform_admin') {
          payload.permissions = formPerms;
        }
        await apiRequest(`/api/v1/roles/${encodeURIComponent(editingRole.id)}`, {
          method: 'PATCH',
          body: payload,
        });
        pushToast(
          'success',
          lang === 'it' ? `Ruolo "${formName.trim()}" aggiornato` : `Updated role "${formName.trim()}"`
        );
      } else {
        const cleanedId = formId.trim();
        await apiRequest('/api/v1/roles', {
          method: 'POST',
          body: {
            ...(cleanedId ? { id: cleanedId } : {}),
            name: formName.trim(),
            description: formDescription.trim(),
            permissions: formPerms,
          },
        });
        pushToast(
          'success',
          lang === 'it' ? `Ruolo "${formName.trim()}" creato` : `Created role "${formName.trim()}"`
        );
      }
      setDrawerOpen(false);
      await loadRoles();
      onRolesChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save role');
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async () => {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/api/v1/roles/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
      pushToast(
        'info',
        lang === 'it' ? `Ruolo "${deleteTarget.name}" eliminato` : `Deleted role "${deleteTarget.name}"`
      );
      setDeleteTarget(null);
      if (editingRole?.id === deleteTarget.id) {
        setDrawerOpen(false);
      }
      await loadRoles();
      onRolesChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to delete role');
    }
  };

  const toggleFormPerm = (perm: string) => {
    if (editingRole?.id === 'platform_admin') return;
    setFormPerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  const toggleFormGroup = (groupPerms: string[]) => {
    if (editingRole?.id === 'platform_admin') return;
    const allSelected = groupPerms.every((p) => formPerms.includes(p));
    setFormPerms((prev) =>
      allSelected
        ? prev.filter((p) => !groupPerms.includes(p))
        : Array.from(new Set([...prev, ...groupPerms]))
    );
  };

  const isFormIdValid = !formId.trim() || /^[a-z][a-z0-9_]{1,47}$/.test(formId.trim());

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.rolesMatrix.title}
        subtitle={t.rolesMatrix.subtitle}
        actions={
          canWrite && (
            <>
              {dirtyRoleIds.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={savingMatrix}
                    onClick={() => setDraftPerms({})}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {t.rolesMatrix.discardChanges}
                  </button>
                  <button
                    type="button"
                    disabled={savingMatrix}
                    onClick={() => void handleSaveMatrix()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {t.rolesMatrix.saveMatrix} ({dirtyRoleIds.length})
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={openCreateDrawer}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {t.rolesMatrix.newRole}
              </button>
            </>
          )
        }
      />

      {loading && roles.length === 0 ? (
        <div className="animate-pulse" aria-busy="true">
          <div className="h-96 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]" />
        </div>
      ) : loadError && roles.length === 0 ? (
        <AccessStateCard
          error={loadError}
          lang={lang}
          requiredPermission="users:read"
          onRetry={() => void loadRoles()}
        />
      ) : (
        <SectionCard
          title={lang === 'it' ? 'Matrice di responsabilità' : 'Responsibility matrix'}
          description={
            canWrite
              ? lang === 'it'
                ? 'Clicca sulle celle per abilitare o revocare i permessi di ciascun ruolo, poi conferma con "Salva matrice".'
                : 'Click cells to grant or revoke permissions per role, then click "Save matrix" to apply.'
              : lang === 'it'
                ? 'Modalità sola lettura: i permessi sono verificati lato server su ogni operazione.'
                : 'Read-only view: permissions are enforced server-side on every operation.'
          }
          headerRight={
            canWrite && dirtyRoleIds.length > 0 ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-amber-700 dark:text-amber-400 tabular-nums">
                  {lang === 'it'
                    ? `${dirtyRoleIds.length} ${dirtyRoleIds.length === 1 ? 'ruolo modificato' : 'ruoli modificati'}`
                    : `${dirtyRoleIds.length} ${dirtyRoleIds.length === 1 ? 'role modified' : 'roles modified'}`}
                </span>
                <button
                  type="button"
                  disabled={savingMatrix}
                  onClick={() => void handleSaveMatrix()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3 h-3" />
                  {t.common.save}
                </button>
              </div>
            ) : undefined
          }
          noPadding
        >
          <div className="overflow-x-auto cf-scroll">
            <table className="cf-table w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)]/60">
                  <th className="sticky left-0 z-10 bg-[var(--bg-subtle)] font-semibold text-[var(--text-secondary)] min-w-[200px]">
                    {lang === 'it' ? 'Permesso' : 'Permission'}
                  </th>
                  {roles.map((r) => {
                    const isDirty = dirtyRoleIds.includes(r.id);
                    const isSuperAdmin = r.id === 'platform_admin';
                    const assignedUsers = r.userCount ?? 0;
                    return (
                      <th
                        key={r.id}
                        title={r.description || undefined}
                        className={`font-semibold text-center whitespace-nowrap min-w-[144px] ${
                          isDirty ? 'bg-amber-500/10 text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <div className="inline-flex items-center gap-1 justify-center">
                          <span>{r.name}</span>
                          {isSuperAdmin && (
                            <span title={t.rolesMatrix.adminLockedHint}>
                              <Lock className="w-3 h-3 text-[var(--text-muted)]" />
                            </span>
                          )}
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() => openEditDrawer(r)}
                              title={t.rolesMatrix.editRole}
                              aria-label={`${t.rolesMatrix.editRole} ${r.name}`}
                              className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--accent-primary)] cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                          {canWrite && !r.system && (
                            <button
                              type="button"
                              disabled={assignedUsers > 0}
                              onClick={() => setDeleteTarget(r)}
                              title={
                                assignedUsers > 0
                                  ? lang === 'it'
                                    ? `Riassegna prima i ${assignedUsers} utenti associati`
                                    : `Reassign ${assignedUsers} assigned user(s) first`
                                  : t.common.delete
                              }
                              aria-label={`${t.common.delete} ${r.name}`}
                              className="p-0.5 rounded text-rose-600/80 dark:text-rose-400/80 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        <div className="font-mono text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
                          {r.id} · {assignedUsers}{' '}
                          {assignedUsers === 1
                            ? lang === 'it'
                              ? 'utente'
                              : 'user'
                            : lang === 'it'
                              ? 'utenti'
                              : 'users'}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
                <tbody className="divide-y divide-[var(--border-divider)]">
                  {permissionGroups.map((group) => (
                    <React.Fragment key={group.domain}>
                      <tr className="bg-[var(--bg-canvas)]/80">
                        <td
                          colSpan={roles.length + 1}
                          className="py-2 px-4 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase"
                        >
                          {group.label}
                        </td>
                      </tr>
                      {group.perms.map((perm) => (
                        <tr key={perm} className="hover:bg-[var(--bg-subtle)]/35">
                          <td className="sticky left-0 z-10 bg-[var(--bg-surface)] font-mono text-xs text-[var(--text-primary)] border-r border-[var(--border-divider)]">
                            {perm}
                          </td>
                          {roles.map((r) => {
                            const eff = getEffectivePerms(r);
                            const checked = eff.includes(perm);
                            const savedChecked = r.permissions.includes(perm);
                            const cellModified = checked !== savedChecked;
                            const isSuperAdmin = r.id === 'platform_admin';

                            return (
                              <td
                                key={r.id}
                                className={`text-center ${cellModified ? 'bg-amber-500/10' : ''}`}
                              >
                                {canWrite && !isSuperAdmin ? (
                                  <button
                                    type="button"
                                    role="checkbox"
                                    aria-checked={checked}
                                    aria-label={`${r.name} — ${perm}`}
                                    onClick={() => toggleMatrixCell(r, perm)}
                                    className={`w-6 h-6 rounded border inline-flex items-center justify-center transition-colors cursor-pointer ${
                                      checked
                                        ? 'border-emerald-600 bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/25'
                                        : 'border-[var(--border-default)] bg-[var(--bg-canvas)] text-transparent hover:border-[var(--accent-primary)]'
                                    } ${cellModified ? 'ring-2 ring-amber-500/50' : ''}`}
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                  </button>
                                ) : checked ? (
                                  <span
                                    title={isSuperAdmin ? t.rolesMatrix.adminLockedHint : undefined}
                                    className="inline-flex items-center justify-center w-6 h-6 rounded bg-emerald-600/10 text-emerald-700 dark:text-emerald-400"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">—</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Create / Edit Role Drawer */}
      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        widthClass="max-w-xl"
        title={editingRole ? `${t.rolesMatrix.editRole}: ${editingRole.name}` : t.rolesMatrix.newRole}
        subtitle={
          editingRole
            ? `${editingRole.id} · ${editingRole.system ? t.rolesMatrix.systemBadge : t.rolesMatrix.customBadge}`
            : lang === 'it'
              ? 'Assegna nome, descrizione e permessi granulari.'
              : 'Configure role metadata and granular permissions.'
        }
        footer={
          <div className="w-full flex items-center justify-between gap-2">
            <div>
              {editingRole && !editingRole.system && (
                <button
                  type="button"
                  disabled={(editingRole.userCount ?? 0) > 0}
                  onClick={() => setDeleteTarget(editingRole)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t.common.delete}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="px-3.5 py-2 text-xs rounded-md border border-[var(--border-default)] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                disabled={savingRole || formName.trim().length < 2 || !isFormIdValid}
                onClick={() => void handleSaveRoleDrawer()}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
              >
                {editingRole ? t.common.save : t.common.create}
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                {t.rolesMatrix.roleName}
              </label>
              <input
                type="text"
                value={formName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormName(val);
                  if (!editingRole && !idManuallyEdited) {
                    setFormId(slugifyRoleId(val));
                  }
                }}
                placeholder={lang === 'it' ? 'es. DevOps Lead' : 'e.g. DevOps Lead'}
                className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                {t.rolesMatrix.roleId}
              </label>
              <input
                type="text"
                value={formId}
                disabled={Boolean(editingRole)}
                onChange={(e) => {
                  setIdManuallyEdited(true);
                  setFormId(e.target.value.toLowerCase());
                }}
                placeholder="devops_lead"
                className={`w-full px-3 py-2 text-xs font-mono rounded-md border bg-[var(--bg-canvas)] text-[var(--text-primary)] disabled:opacity-60 ${
                  !isFormIdValid ? 'border-rose-500' : 'border-[var(--border-default)]'
                }`}
              />
              {!isFormIdValid && (
                <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                  {lang === 'it'
                    ? 'Usa lettere minuscole, numeri e underscore (es. devops_lead).'
                    : 'Use lowercase letters, numbers, and underscores (e.g. devops_lead).'}
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              {t.rolesMatrix.roleDescription}
            </label>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder={
                lang === 'it'
                  ? 'Descrivi le responsabilità operative o di governance di questo ruolo...'
                  : 'Describe the operational or governance responsibilities of this role...'
              }
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] resize-none"
            />
          </div>

          {!editingRole && roles.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                {t.rolesMatrix.cloneFrom}
              </label>
              <select
                defaultValue=""
                onChange={(e) => {
                  const source = roles.find((r) => r.id === e.target.value);
                  setFormPerms(source ? [...source.permissions] : []);
                }}
                className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              >
                <option value="">{t.rolesMatrix.emptyTemplate}</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.permissions.length} {lang === 'it' ? 'permessi' : 'permissions'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {editingRole?.id === 'platform_admin' && (
            <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{t.rolesMatrix.adminLockedHint}</span>
            </div>
          )}

          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                {lang === 'it' ? 'Permessi assegnati' : 'Assigned permissions'}
              </span>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {formPerms.length} / {allPermissions.length}
              </span>
            </div>

            {permissionGroups.map((group) => {
              const allSelected = group.perms.every((p) => formPerms.includes(p));
              const locked = editingRole?.id === 'platform_admin';
              return (
                <div
                  key={group.domain}
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]/60 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">{group.label}</span>
                    {!locked && (
                      <button
                        type="button"
                        onClick={() => toggleFormGroup(group.perms)}
                        className="text-[11px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        {allSelected
                          ? lang === 'it'
                            ? 'Deseleziona tutti'
                            : 'Clear all'
                          : lang === 'it'
                            ? 'Seleziona tutti'
                            : 'Select all'}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {group.perms.map((perm) => {
                      const checked = formPerms.includes(perm);
                      return (
                        <label
                          key={perm}
                          className={`flex items-center gap-2 text-xs font-mono ${
                            locked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={locked}
                            onChange={() => toggleFormPerm(perm)}
                            className="accent-[var(--accent-primary)]"
                          />
                          <span className="text-[var(--text-primary)]">{perm}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </RightDrawer>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteRole()}
        title={t.rolesMatrix.deleteConfirmTitle}
        description={
          deleteTarget
            ? `${t.rolesMatrix.deleteConfirmDesc} (${deleteTarget.name} · ${deleteTarget.id})`
            : t.rolesMatrix.deleteConfirmDesc
        }
        confirmLabel={t.common.delete}
        cancelLabel={t.common.cancel}
        danger
      />
    </div>
  );
}
