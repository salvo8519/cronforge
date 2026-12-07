import { useCallback, useEffect, useState } from 'react';
import { Plus, Shield } from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { RoleItem, UserItem } from '../types';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { AccessStateCard, PageHeader, SectionCard, type PageLoadError } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface UsersResponse {
  users: UserItem[];
  roles: RoleItem[];
  allPermissions: string[];
}

export function UsersRbacPage({
  canWrite,
  onOpenRolesMatrix,
}: {
  canWrite: boolean;
  onOpenRolesMatrix?: () => void;
}) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [data, setData] = useState<UsersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<PageLoadError | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectUser, setInspectUser] = useState<UserItem | null>(null);

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [roleId, setRoleId] = useState('job_operator');
  const [password, setPassword] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<UsersResponse>('/api/v1/users');
      setData(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load users & roles';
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
    void loadData();
  }, [loadData]);

  const handleCreateUser = async () => {
    try {
      await apiRequest('/api/v1/users', {
        method: 'POST',
        body: { email, fullName, roleId, password },
      });
      pushToast('success', `Created user ${email}`);
      setDrawerOpen(false);
      setEmail('');
      setFullName('');
      setPassword('');
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  const handleUpdateUser = async (userId: string, patch: { roleId?: string; active?: boolean }) => {
    try {
      await apiRequest(`/api/v1/users/${userId}`, { method: 'PATCH', body: patch });
      pushToast('success', 'User updated');
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const userCols: DataTableColumn<UserItem>[] = [
    {
      key: 'user',
      header: 'User',
      render: (u) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{u.fullName}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">{u.email}</div>
        </div>
      ),
    },
    {
      key: 'role',
      header: t.usersRbac.role,
      render: (u) =>
        canWrite ? (
          <select
            value={u.roleId}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => void handleUpdateUser(u.id, { roleId: e.target.value })}
            className="px-2 py-1 text-xs font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            {(data?.roles ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="font-mono text-xs">{u.roleId}</span>
        ),
    },
    {
      key: 'status',
      header: t.common.status,
      render: (u) => (
        <span className={`text-xs font-medium ${u.active ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-muted)]'}`}>
          {u.active ? t.common.active : 'Disabled'}
        </span>
      ),
    },
    {
      key: 'lastLogin',
      header: 'Last Login',
      align: 'right',
      render: (u) => <span className="font-mono text-xs tabular-nums">{formatDateTime(u.lastLoginAt, lang)}</span>,
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (u) =>
        canWrite ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleUpdateUser(u.id, { active: !u.active });
            }}
            className="px-2.5 py-1 text-xs rounded border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {u.active ? t.usersRbac.deactivate : t.usersRbac.activate}
          </button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.usersRbac.title}
        subtitle={t.usersRbac.subtitle}
        actions={
          <>
            {onOpenRolesMatrix && (
              <button
                type="button"
                onClick={onOpenRolesMatrix}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
              >
                <Shield className="w-3.5 h-3.5" />
                {t.usersRbac.manageRoles}
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {t.usersRbac.newUser}
              </button>
            )}
          </>
        }
      />

      {loadError && !data ? (
        <AccessStateCard
          error={loadError}
          lang={lang}
          requiredPermission="users:read"
          onRetry={() => void loadData()}
        />
      ) : (
        <SectionCard noPadding>
          <DataTable
            columns={userCols}
            rows={data?.users ?? []}
            rowKey={(u) => u.id}
            loading={loading}
            emptyMessage={t.common.noData}
            onRowClick={(u) => setInspectUser(u)}
          />
        </SectionCard>
      )}

      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t.usersRbac.newUser}
        footer={
          <>
            <button type="button" onClick={() => setDrawerOpen(false)} className="px-3.5 py-2 text-xs rounded-md border border-[var(--border-default)] cursor-pointer">
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={!email.trim() || !fullName.trim() || password.length < 8}
              onClick={() => void handleCreateUser()}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
            >
              {t.common.create}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.usersRbac.fullName}</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.usersRbac.role}</label>
            <select
              value={roleId}
              onChange={(e) => setRoleId(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            >
              {(data?.roles ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.id})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Password (min 8 chars)</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
        </div>
      </RightDrawer>

      {/* Read-Only User Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectUser)}
        onClose={() => setInspectUser(null)}
        widthClass="max-w-lg"
        title={inspectUser ? inspectUser.fullName : ''}
        subtitle={
          inspectUser
            ? `${inspectUser.email} · ${lang === 'it' ? 'Dettaglio in sola lettura' : 'Read-only detail'}`
            : undefined
        }
        footer={
          <button
            type="button"
            onClick={() => setInspectUser(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectUser && (() => {
          const role = (data?.roles ?? []).find((r) => r.id === inspectUser.roleId);
          return (
            <div className="space-y-4">
              <DetailInspector
                items={[
                  { label: 'ID', value: inspectUser.id, mono: true },
                  { label: t.usersRbac.fullName, value: inspectUser.fullName },
                  { label: 'Email', value: inspectUser.email, mono: true },
                  { label: t.usersRbac.role, value: role ? `${role.name} (${role.id})` : inspectUser.roleId, mono: true },
                  {
                    label: t.common.status,
                    value: inspectUser.active ? t.common.active : lang === 'it' ? 'Disattivato' : 'Disabled',
                  },
                  { label: lang === 'it' ? 'Creato il' : 'Created at', value: formatDateTime(inspectUser.createdAt, lang), mono: true },
                  { label: lang === 'it' ? 'Ultimo accesso' : 'Last login', value: formatDateTime(inspectUser.lastLoginAt, lang), mono: true },
                ]}
              />
              {role && (
                <div>
                  <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    {lang === 'it' ? 'Permessi assegnati dal ruolo' : 'Permissions granted by role'} ({role.permissions.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {role.permissions.map((perm) => (
                      <span
                        key={perm}
                        className="px-2 py-0.5 text-[11px] font-mono rounded bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-default)]"
                      >
                        {perm}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </RightDrawer>
    </div>
  );
}
