import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Plus, SlidersHorizontal, Trash2, XCircle } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { Applicant, OrgUserRow, ReviewRule, RuleCondition } from '../api/types';
import { PriorityBadge } from '../components/StatusBadge';
import { useToast } from '../components/Toast';

export function RulesPage() {
  const { pushToast } = useToast();
  const [rules, setRules] = useState<ReviewRule[]>([]);
  const [users, setUsers] = useState<OrgUserRow[]>([]);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create form state
  const [name, setName] = useState('');
  const [combineOp, setCombineOp] = useState<'AND' | 'OR'>('AND');
  const [conditions, setConditions] = useState<Array<{
    field: RuleCondition['field'];
    operator: RuleCondition['operator'];
    value: string;
  }>>([{ field: 'amount', operator: 'greater_than', value: '5000000' }]);
  const [outcomeType, setOutcomeType] = useState<'review' | 'decline'>('review');
  const [reviewCount, setReviewCount] = useState(2);
  const [groupType, setGroupType] = useState<'all_reviewers' | 'all_admins' | 'named_users'>('all_reviewers');
  const [namedUserIds, setNamedUserIds] = useState<string[]>([]);
  const [priority, setPriority] = useState<'Low' | 'Normal' | 'High' | 'Urgent'>('Normal');
  const [declineReason, setDeclineReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rRes, uRes, aRes] = await Promise.all([
        apiFetch<{ rules: ReviewRule[] }>('/api/rules'),
        apiFetch<{ users: OrgUserRow[] }>('/api/users'),
        apiFetch<{ applicants: Applicant[] }>('/api/applicants'),
      ]);
      setRules(rRes.rules);
      setUsers(uRes.users);
      setApplicants(aRes.applicants);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load rules');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const parsedConditions: RuleCondition[] = conditions.map((c) => {
        if (c.operator === 'is_one_of') {
          const items = c.value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          return {
            field: c.field,
            operator: c.operator,
            value: c.field === 'amount' ? items.map(Number) : items,
          };
        }
        return {
          field: c.field,
          operator: c.operator,
          value: c.field === 'amount' ? Number(c.value) : c.value.trim(),
        };
      });

      await apiFetch('/api/rules', {
        method: 'POST',
        json: {
          name,
          enabled: true,
          combine_operator: combineOp,
          conditions: parsedConditions,
          outcome_type: outcomeType,
          ...(outcomeType === 'review'
            ? {
                review_count: reviewCount,
                reviewer_group_type: groupType,
                named_user_ids: groupType === 'named_users' ? namedUserIds : null,
                priority,
              }
            : { decline_reason: declineReason }),
        },
      });
      setName('');
      setDeclineReason('');
      pushToast('Rule created.', 'success');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create rule');
    }
  };

  const handleReorder = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const copy = [...rules];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item!);
    setError(null);
    try {
      const res = await apiFetch<{ rules: ReviewRule[] }>('/api/rules/reorder', {
        method: 'POST',
        json: { rule_ids: copy.map((r) => r.id) },
      });
      setRules(res.rules);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Reorder failed');
    }
  };

  const handleToggle = async (rule: ReviewRule) => {
    setError(null);
    try {
      await apiFetch(`/api/rules/${rule.id}`, {
        method: 'PATCH',
        json: { enabled: !rule.enabled },
      });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Toggle failed');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/api/rules/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1>Review Routing Rules</h1>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      <div className="card">
        <h2 className="section-title"><Plus size={16} /> Add Rule</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Rules are evaluated top-to-bottom; first matching enabled rule wins. Note: amount
          conditions use minor currency units (e.g. 5000000 = £50,000.00). Default fallback is
          2 reviews from all Reviewers at Normal priority.
        </p>

        <form onSubmit={(e) => void handleCreate(e)} style={{ display: 'grid', gap: '0.85rem' }}>
          <div className="form-grid">
            <label className="field">
              Rule Name
              <input value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field">
              Combine Conditions
              <select
                value={combineOp}
                onChange={(e) => setCombineOp(e.target.value as 'AND' | 'OR')}
              >
                <option value="AND">ALL match (AND)</option>
                <option value="OR">ANY match (OR)</option>
              </select>
            </label>
            <label className="field">
              Outcome
              <select
                value={outcomeType}
                onChange={(e) => setOutcomeType(e.target.value as 'review' | 'decline')}
              >
                <option value="review">Require Reviews</option>
                <option value="decline">Decline Automatically</option>
              </select>
            </label>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.4rem' }}>
              <strong>Conditions</strong>
              <button
                type="button"
                className="small"
                onClick={() =>
                  setConditions((c) => [
                    ...c,
                    { field: 'programme', operator: 'equals', value: 'Education' },
                  ])
                }
              >
                <Plus size={14} /> Add Condition
              </button>
            </div>
            {conditions.map((c, idx) => (
              <div key={idx} className="row" style={{ marginBottom: '0.4rem' }}>
                <select
                  value={c.field}
                  onChange={(e) => {
                    const next = [...conditions];
                    next[idx] = { ...c, field: e.target.value as RuleCondition['field'] };
                    setConditions(next);
                  }}
                >
                  <option value="amount">amount (minor units)</option>
                  <option value="programme">programme</option>
                  <option value="applicant_type">applicant_type</option>
                  <option value="applicant">applicant (id)</option>
                </select>
                <select
                  value={c.operator}
                  onChange={(e) => {
                    const next = [...conditions];
                    next[idx] = { ...c, operator: e.target.value as RuleCondition['operator'] };
                    setConditions(next);
                  }}
                >
                  <option value="equals">equals</option>
                  <option value="not_equals">not_equals</option>
                  <option value="greater_than">greater_than</option>
                  <option value="less_than">less_than</option>
                  <option value="is_one_of">is_one_of (comma-separated)</option>
                </select>
                {c.field === 'applicant' && c.operator !== 'is_one_of' ? (
                  <select
                    value={c.value}
                    onChange={(e) => {
                      const next = [...conditions];
                      next[idx] = { ...c, value: e.target.value };
                      setConditions(next);
                    }}
                  >
                    <option value="">Select applicant...</option>
                    {applicants.map((ap) => (
                      <option key={ap.id} value={ap.id}>
                        {ap.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={c.value}
                    placeholder={
                      c.operator === 'is_one_of' ? 'Charity, School' : 'Value...'
                    }
                    onChange={(e) => {
                      const next = [...conditions];
                      next[idx] = { ...c, value: e.target.value };
                      setConditions(next);
                    }}
                    required
                  />
                )}
                {conditions.length > 1 && (
                  <button
                    type="button"
                    className="small"
                    onClick={() => setConditions((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          {outcomeType === 'review' ? (
            <div className="form-grid">
              <label className="field">
                Required Reviews (1-4)
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={reviewCount}
                  onChange={(e) => setReviewCount(Number(e.target.value))}
                />
              </label>
              <label className="field">
                Reviewer Group
                <select
                  value={groupType}
                  onChange={(e) =>
                    setGroupType(
                      e.target.value as 'all_reviewers' | 'all_admins' | 'named_users'
                    )
                  }
                >
                  <option value="all_reviewers">All Reviewers</option>
                  <option value="all_admins">All Admins</option>
                  <option value="named_users">Named Users</option>
                </select>
              </label>
              <label className="field">
                Priority
                <select
                  value={priority}
                  onChange={(e) =>
                    setPriority(e.target.value as 'Low' | 'Normal' | 'High' | 'Urgent')
                  }
                >
                  <option value="Low">Low</option>
                  <option value="Normal">Normal</option>
                  <option value="High">High</option>
                  <option value="Urgent">Urgent</option>
                </select>
              </label>
              {groupType === 'named_users' && (
                <label className="field">
                  Named Reviewers
                  <select
                    multiple
                    value={namedUserIds}
                    onChange={(e) =>
                      setNamedUserIds([...e.target.selectedOptions].map((o) => o.value))
                    }
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          ) : (
            <label className="field">
              Automatic Decline Reason
              <input
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                required
              />
            </label>
          )}

          <div>
            <button type="submit" className="primary">
              Create Rule
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <h2 className="section-title"><SlidersHorizontal size={17} /> Ordered Rules ({rules.length})</h2>
        {loading ? (
          <div className="empty-state">Loading rules...</div>
        ) : rules.length === 0 ? (
          <div className="empty-state">
            No custom rules configured. Default: 2 reviews from all Reviewers at Normal priority.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Name</th>
                  <th>Conditions</th>
                  <th>Outcome</th>
                  <th>Enabled</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r, idx) => (
                  <tr key={r.id}>
                    <td>
                      <div className="row" style={{ gap: '0.25rem' }}>
                        <span>#{r.sort_order}</span>
                        <button
                          type="button"
                          className="small"
                          disabled={idx === 0}
                          onClick={() => void handleReorder(idx, -1)}
                          title="Move up"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          className="small"
                          disabled={idx === rules.length - 1}
                          onClick={() => void handleReorder(idx, 1)}
                          title="Move down"
                        >
                          <ArrowDown size={13} />
                        </button>
                      </div>
                    </td>
                    <td style={{ fontWeight: 600 }}>{r.name}</td>
                    <td className="mono">
                      ({r.combine_operator}){' '}
                      {r.conditions
                        .map(
                          (c) =>
                            `${c.field} ${c.operator} ${Array.isArray(c.value) ? c.value.join('|') : c.value}`
                        )
                        .join(` ${r.combine_operator} `)}
                    </td>
                    <td>
                      {r.outcome_type === 'decline' ? (
                        <span className="badge badge-danger">
                          Auto-decline: {r.decline_reason}
                        </span>
                      ) : (
                        <div className="row" style={{ gap: '0.35rem' }}>
                          <span className="badge badge-info">
                            {r.review_count} reviews · {r.reviewer_group_type}
                          </span>
                          <PriorityBadge priority={r.priority} />
                        </div>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`small ${r.enabled ? 'primary' : ''}`}
                        onClick={() => void handleToggle(r)}
                      >
                        {r.enabled ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                        {r.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="small danger"
                        onClick={() => void handleDelete(r.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
