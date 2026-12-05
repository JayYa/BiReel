import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { AlertCircle, BookOpen, Lock, Pencil, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CUSTOM_TERMS_VERSION_CONFLICT_MESSAGE, customTermsLockedMessage } from '../../../shared/customTerms.js';
import type { CustomTerm, CustomTermInput, CustomTermsResponse } from '../../../shared/types.js';
import { ApiRequestError, type BiReelApiClient } from '../../api.js';

const EMPTY_DRAFT: CustomTermInput = { source: '', target: '', note: '' };
const REFRESH_POLL_MS = 2000;

function originLabel(term: CustomTerm): string {
  return term.origin === 'manual' ? '手动' : `预分析 · ${term.originVideoTitle}`;
}

function sameSnapshot(a: CustomTermsResponse, b: CustomTermsResponse): boolean {
  return a.version === b.version && a.lockedByVideoTitle === b.lockedByVideoTitle;
}

interface EditingDraft extends CustomTermInput {
  id: string;
}

export function CustomTermsEditor({ api }: { api: BiReelApiClient }) {
  const [table, setTable] = useState<CustomTermsResponse | null>(null);
  const [search, setSearch] = useState('');
  const [newDraft, setNewDraft] = useState<CustomTermInput>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<EditingDraft | null>(null);
  const [conflictAtVersion, setConflictAtVersion] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const lockedBy = table?.lockedByVideoTitle;
  const conflict = table !== null && conflictAtVersion === table.version;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reload = async () => {
    try {
      const loaded = await api.fetchCustomTerms();
      if (!mountedRef.current) return;
      setTable(loaded);
      setConflictAtVersion(null);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : '读取术语表失败');
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    let loadedOnce = false;
    const refresh = () => {
      api.fetchCustomTerms({ signal: controller.signal }).then(
        (loaded) => {
          if (controller.signal.aborted) return;
          if (loadedOnce) {
            setTable((current) => (current && sameSnapshot(current, loaded) ? current : loaded));
            return;
          }
          loadedOnce = true;
          setTable(loaded);
        },
        (err: unknown) => {
          if (!controller.signal.aborted && !loadedOnce) {
            setError(err instanceof Error ? err.message : '读取术语表失败');
          }
        },
      );
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [api]);

  const submit = async (write: (version: number) => Promise<CustomTermsResponse>): Promise<boolean> => {
    if (!table) return false;
    setError(null);
    try {
      const saved = await write(table.version);
      if (!mountedRef.current) return false;
      setTable(saved);
      setConflictAtVersion(null);
      return true;
    } catch (err) {
      if (!mountedRef.current) return false;
      if (err instanceof ApiRequestError && err.code === 'CUSTOM_TERMS_VERSION_CONFLICT') {
        setConflictAtVersion(table.version);
      } else if (err instanceof ApiRequestError && err.code === 'CUSTOM_TERMS_LOCKED') {
        await reload();
      } else {
        setError(err instanceof Error ? err.message : '保存术语失败');
      }
      return false;
    }
  };

  const handleAdd = async () => {
    if (await submit((version) => api.addCustomTerm(version, newDraft))) {
      setNewDraft(EMPTY_DRAFT);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    const { id, ...term } = editing;
    if (await submit((version) => api.updateCustomTerm(version, id, term))) {
      setEditing(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (await submit((version) => api.deleteCustomTerm(version, id))) {
      if (editing?.id === id) setEditing(null);
    }
  };

  const query = search.trim().toLowerCase();
  const visible = (table?.entries ?? []).filter((term) => term.source.toLowerCase().includes(query));

  return (
    <section aria-labelledby="custom-terms-heading">
      <h3 id="custom-terms-heading">
        <BookOpen />
        Custom Terms 术语表
      </h3>
      <p>固定专有名词和领域术语的译法；译文留空表示保留原文，同一原文可按适用场景添加多条译法</p>

      <Field>
        <FieldLabel>按原文搜索</FieldLabel>
        <Input type="search" value={search} onValueChange={(value) => setSearch(value)} />
      </Field>

      {lockedBy !== undefined && (
        <p role="status">
          <Lock />
          {customTermsLockedMessage(lockedBy)}
        </p>
      )}
      {conflict && (
        <p role="alert">
          <AlertCircle />
          {CUSTOM_TERMS_VERSION_CONFLICT_MESSAGE}
          <Button onClick={reload}>
            <RefreshCw />
            刷新术语表
          </Button>
        </p>
      )}
      {error && (
        <p role="alert">
          <AlertCircle />
          {error}
        </p>
      )}

      <div className="table-scroll">
        <table aria-label="Custom Terms">
          <thead>
            <tr>
              <th scope="col">原文</th>
              <th scope="col">译文</th>
              <th scope="col">适用场景</th>
              <th scope="col">来源</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((term) =>
              editing?.id === term.id ? (
                <tr key={term.id}>
                  <td>
                    <Input
                      aria-label="编辑原文"
                      readOnly={lockedBy !== undefined}
                      value={editing.source}
                      onValueChange={(value) => setEditing({ ...editing, source: value })}
                    />
                  </td>
                  <td>
                    <Input
                      aria-label="编辑译文"
                      readOnly={lockedBy !== undefined}
                      value={editing.target}
                      placeholder="留空表示保留原文"
                      onValueChange={(value) => setEditing({ ...editing, target: value })}
                    />
                  </td>
                  <td>
                    <Input
                      aria-label="编辑适用场景"
                      readOnly={lockedBy !== undefined}
                      value={editing.note}
                      onValueChange={(value) => setEditing({ ...editing, note: value })}
                    />
                  </td>
                  <td>{originLabel(term)}</td>
                  <td className="term-actions">
                    <Button onClick={handleSaveEdit} disabled={lockedBy !== undefined || !editing.source.trim()}>
                      <Save />
                      保存术语
                    </Button>
                    <Button onClick={() => setEditing(null)}>
                      <X />
                      取消
                    </Button>
                  </td>
                </tr>
              ) : (
                <tr key={term.id}>
                  <td>{term.source}</td>
                  <td>{term.target || '（保留原文）'}</td>
                  <td>{term.note}</td>
                  <td>{originLabel(term)}</td>
                  <td className="term-actions">
                    <Button
                      aria-label={`编辑 ${term.source}`}
                      disabled={lockedBy !== undefined}
                      onClick={() =>
                        setEditing({ id: term.id, source: term.source, target: term.target, note: term.note })
                      }
                    >
                      <Pencil />
                    </Button>
                    <Button
                      aria-label={`删除 ${term.source}`}
                      disabled={lockedBy !== undefined}
                      onClick={() => handleDelete(term.id)}
                    >
                      <Trash2 />
                    </Button>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      {table && table.entries.length === 0 && <p>术语表为空</p>}

      <div className="columns">
        <Field>
          <FieldLabel>新术语原文</FieldLabel>
          <Input
            readOnly={lockedBy !== undefined}
            value={newDraft.source}
            onValueChange={(value) => setNewDraft({ ...newDraft, source: value })}
          />
        </Field>
        <Field>
          <FieldLabel>新术语译文</FieldLabel>
          <Input
            readOnly={lockedBy !== undefined}
            value={newDraft.target}
            placeholder="留空表示保留原文"
            onValueChange={(value) => setNewDraft({ ...newDraft, target: value })}
          />
        </Field>
        <Field>
          <FieldLabel>新术语适用场景</FieldLabel>
          <Input
            readOnly={lockedBy !== undefined}
            value={newDraft.note}
            onValueChange={(value) => setNewDraft({ ...newDraft, note: value })}
          />
        </Field>
      </div>
      <Button onClick={handleAdd} disabled={!table || lockedBy !== undefined || !newDraft.source.trim()}>
        <Plus />
        添加术语
      </Button>
    </section>
  );
}
