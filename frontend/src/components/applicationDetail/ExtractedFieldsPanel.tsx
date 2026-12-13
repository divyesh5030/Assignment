import { Check, Sparkles } from 'lucide-react';
import { apiFetch } from '../../api/client';
import type { ApplicationValue } from '../../api/types';
import {
  APPLICATION_FIELD_LABELS,
  ORDERED_APPLICATION_FIELDS,
  PROGRAMME_CATEGORIES,
} from '../../constants/domain';

interface FieldEditState {
  val: string;
  cur: string;
}

interface ExtractedFieldsPanelProps {
  applicationId: string;
  version: number;
  values: ApplicationValue[];
  editFieldValues: Record<string, FieldEditState>;
  dirtyEdits: boolean;
  isOfficerOrAdmin: boolean;
  onFieldChange: (fieldName: string, next: FieldEditState) => void;
  onRunMutation: (fn: () => Promise<void>, successMessage?: string) => Promise<void>;
}

/**
 * Displays extracted PDF values with confidence meters and inline officer corrections.
 */
export function ExtractedFieldsPanel({
  applicationId,
  version,
  values,
  editFieldValues,
  dirtyEdits,
  isOfficerOrAdmin,
  onFieldChange,
  onRunMutation,
}: ExtractedFieldsPanelProps) {
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
        <div className="row">
          <h2 style={{ margin: 0 }}>Extracted &amp; Corrected Values</h2>
          {dirtyEdits && <span className="badge badge-warning">Unsaved changes</span>}
        </div>
        {isOfficerOrAdmin && (
          <button
            type="button"
            className="small"
            onClick={() =>
              void onRunMutation(
                () =>
                  apiFetch(`/api/applications/${applicationId}/re-extract`, {
                    method: 'POST',
                  }),
                'Re-extraction queued'
              )
            }
          >
            <Sparkles size={13} /> Re-extract PDF
          </button>
        )}
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Field</th>
              <th>Extracted &amp; Confidence</th>
              <th>Effective / User Correction</th>
            </tr>
          </thead>
          <tbody>
            {ORDERED_APPLICATION_FIELDS.map((fname) => {
              const row = values.find((v) => v.field_name === fname);
              const conf = row ? Number(row.confidence) : 0;
              const pct = Math.round(conf * 100);
              const barClass = conf >= 0.85 ? 'success' : conf >= 0.5 ? 'warning' : 'danger';
              const editState = editFieldValues[fname] ?? { val: '', cur: '' };

              return (
                <tr key={fname}>
                  <td style={{ fontWeight: 600 }}>{APPLICATION_FIELD_LABELS[fname]}</td>
                  <td style={{ minWidth: 165 }}>
                    <div>
                      {row?.extracted_value ? (
                        <>
                          {row.extracted_currency ? `${row.extracted_currency} ` : ''}
                          {row.extracted_value}
                        </>
                      ) : (
                        <span className="muted">null</span>
                      )}
                    </div>
                    <div className="row" style={{ gap: '0.4rem', marginTop: '0.25rem' }}>
                      <div className="progress-track" style={{ width: 80 }}>
                        <div className={`progress-fill ${barClass}`} style={{ width: `${pct}%` }} />
                      </div>
                      <span className="muted num" style={{ fontSize: '0.73rem' }}>
                        {pct}%
                      </span>
                    </div>
                  </td>
                  <td>
                    {isOfficerOrAdmin ? (
                      <div className="row" style={{ gap: '0.35rem' }}>
                        {fname === 'suggested_programme' ? (
                          <select
                            value={editState.val}
                            onChange={(e) =>
                              onFieldChange(fname, { ...editState, val: e.target.value })
                            }
                          >
                            <option value="">--</option>
                            {PROGRAMME_CATEGORIES.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={editState.val}
                            onChange={(e) =>
                              onFieldChange(fname, { ...editState, val: e.target.value })
                            }
                            style={{ width: fname === 'amount_requested' ? 110 : 195 }}
                          />
                        )}
                        {fname === 'amount_requested' && (
                          <input
                            type="text"
                            placeholder="GBP"
                            maxLength={3}
                            value={editState.cur}
                            onChange={(e) =>
                              onFieldChange(fname, {
                                ...editState,
                                cur: e.target.value.toUpperCase(),
                              })
                            }
                            style={{ width: 62 }}
                          />
                        )}
                        {row?.corrected_value !== null && row?.corrected_value !== undefined && (
                          <span className="badge badge-info">Corrected</span>
                        )}
                      </div>
                    ) : (
                      <span>{row?.corrected_value ?? row?.extracted_value ?? '—'}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {isOfficerOrAdmin && (
        <div style={{ marginTop: '0.85rem' }}>
          <button
            type="button"
            className="primary"
            onClick={() =>
              void onRunMutation(
                () =>
                  apiFetch(`/api/applications/${applicationId}/values`, {
                    method: 'PATCH',
                    json: {
                      version,
                      values: ORDERED_APPLICATION_FIELDS.map((fname) => ({
                        field_name: fname,
                        corrected_value: editFieldValues[fname]?.val.trim() || null,
                        ...(fname === 'amount_requested'
                          ? { corrected_currency: editFieldValues[fname]?.cur.trim() || null }
                          : {}),
                      })),
                    },
                  }),
                'Corrected values saved'
              )
            }
          >
            <Check size={14} /> Save Corrections
          </button>
        </div>
      )}
    </div>
  );
}
