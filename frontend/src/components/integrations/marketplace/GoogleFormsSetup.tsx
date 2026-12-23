import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Save } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection, type SetupResource } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { Notice } from '../../calendar/shared/ui';
import { GoogleFileChooser } from './GoogleFileChooser';
import { LEAD_FIELDS } from './TallySetup';

interface QuestionDetail {
  type: string;
  targets: string[];
  suggested: string | null;
}

interface FormDetail {
  questions: number;
  collectsEmail: boolean;
  responderUri: string | null;
}

const questionDetail = (q: SetupResource): QuestionDetail => q.detail as unknown as QuestionDetail;

const suggestedMap = (questions: SetupResource[]): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const q of questions) {
    const target = questionDetail(q).suggested;
    if (target) map[target] = q.id;
  }
  return map;
};

/**
 * Google Forms setup: choose the form from Google Drive, check which question
 * fills which lead field, save. The server re-validates every choice against Google before storing it.
 */
export const GoogleFormsSetup: React.FC<{
  connection: IntegrationConnection;
  onSaved: (connection: IntegrationConnection) => void;
  onCancel: () => void;
}> = ({ connection, onSaved, onCancel }) => {
  const saved = connection.settings as { formId?: string; formName?: string; fieldMap?: Record<string, string> };
  const [formName, setFormName] = useState<string | null>(saved.formName ?? null);
  const [form, setForm] = useState<SetupResource | null>(null);
  const [questions, setQuestions] = useState<SetupResource[] | null>(null);
  const [fieldMap, setFieldMap] = useState<Record<string, string>>(saved.fieldMap ?? {});
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [saving, setSaving] = useState(false);

  const openForm = async (formId: string) => {
    setError(null);
    setOpening(true);
    setForm(null);
    setQuestions(null);
    try {
      const [found] = await integrationsApi.resources(connection.id, 'form', formId);
      if (!found) throw new Error('That Google Form was not found.');
      const list = await integrationsApi.resources(connection.id, 'questions', found.id);
      setForm(found);
      setFormName(found.name);
      setQuestions(list);
      // Keep the saved mapping for the saved form; another form starts from the server's suggestion.
      setFieldMap(found.id === saved.formId && saved.fieldMap ? saved.fieldMap : suggestedMap(list));
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setOpening(false);
    }
  };

  useEffect(() => {
    if (saved.formId) void openForm(saved.formId);
    // The saved setup does not change while this panel is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);

  const taken = useMemo(() => new Map(Object.entries(fieldMap).map(([target, id]) => [id, target])), [fieldMap]);
  const canSave = Boolean(form && questions?.length && (fieldMap.email || fieldMap.phone)) && !saving && !opening;
  const detail = form?.detail as unknown as FormDetail | undefined;

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await integrationsApi.updateSettings(connection.id, { formId: form.id, fieldMap });
      toast.success(updated.latestRun ? 'Saved. Importing the responses already in the form. You choose when to call them; new responses are called right away.' : 'Saved.');
      onSaved(updated);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1';

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-4">
      <div className="flex items-center gap-2 text-xs font-bold text-white">
        <ClipboardList className="w-4 h-4 text-slate-400" /> Choose the form your leads fill in
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <GoogleFileChooser
        connectionId={connection.id}
        what="Google Form"
        fileName={formName}
        hint={`RealtyVA can open only the form you choose, not the rest of your Drive. This Google account must own the form or be able to edit it.${detail?.collectsEmail ? ' This form collects email addresses.' : ''}`}
        loading={opening}
        disabled={saving}
        onPick={(file) => {
          setFormName(file.name || null);
          void openForm(file.id);
        }}
        onError={setError}
      />

      {form && questions && questions.length === 0 && <Notice tone="warning">This form has no questions yet. Add the name, email and phone questions, then choose it again.</Notice>}

      {questions && questions.length > 0 && (
        <div className="space-y-2">
          <div className="text-2xs text-slate-500">
            We matched these questions automatically. Change any that are wrong; answers to unmapped questions are kept on the lead as custom fields. Responses without an
            email or phone are skipped.
          </div>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {LEAD_FIELDS.map((f) => {
              const options = questions.filter((q) => questionDetail(q).targets.includes(f.key));
              return (
                <div key={f.key}>
                  <label className={label} htmlFor={`gform-map-${connection.id}-${f.key}`} title={f.hint}>
                    {f.label}
                    {(f.key === 'email' || f.key === 'phone') && <span className="normal-case tracking-normal text-slate-600"> · email or phone required</span>}
                  </label>
                  <Select
                    id={`gform-map-${connection.id}-${f.key}`}
                    value={fieldMap[f.key] ?? ''}
                    disabled={saving}
                    onChange={(e) =>
                      setFieldMap((m) => {
                        const next = { ...m };
                        if (e.target.value) next[f.key] = e.target.value;
                        else delete next[f.key];
                        return next;
                      })
                    }
                  >
                    <option value="">— Not mapped —</option>
                    {options.map((q) => {
                      const other = taken.get(q.id);
                      return (
                        <option key={q.id} value={q.id} disabled={Boolean(other && other !== f.key)}>
                          {q.name}
                          {other && other !== f.key ? ' (already mapped)' : ''}
                        </option>
                      );
                    })}
                  </Select>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" icon={<Save />} onClick={() => void save()} disabled={!canSave} loading={saving}>
          Save and import
        </Button>
      </div>
    </div>
  );
};
