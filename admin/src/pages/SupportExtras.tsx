import {Building2, Check, Globe, Mail, Pencil, Phone, Plus, RotateCcw, Search, Ticket, Trash2} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Badge, Button, Card, Empty, Input, Modal, Segmented, Select, useConfirm, useToast} from '@/components/ui';
import {ApiError} from '@/lib/api';
import {dateTime, timeAgo} from '@/lib/format';
import {useApiGet} from '@/lib/organizations';
import {ENQUIRY_TOPIC, supportApi, type EnquiryList, type EnquiryTopic, type Macro} from '@/lib/support';
import {Pager} from './DemoCalls';
import {Notice} from './NangoForms';
import type {NewTicketPreset} from './SupportTicket';

// ------------------------------------------------------------------ website enquiries

/** Contact us messages from the website: sales leads and support questions from people without an account. */
export const Enquiries = ({onOpenTicket, onChanged}: {onOpenTicket: (p: NewTicketPreset) => void; onChanged: () => void}) => {
  const [filter, setFilter] = useState<'new' | 'handled' | 'all'>('new');
  const [topic, setTopic] = useState<'' | EnquiryTopic>('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const {data, error, reload} = useApiGet<EnquiryList>(
    `/admin/support/enquiries?filter=${filter}&page=${page}&pageSize=25${topic ? `&topic=${topic}` : ''}${query ? `&q=${encodeURIComponent(query)}` : ''}`,
    'Could not load website enquiries.',
  );

  const handle = async (id: string, handled: boolean) => {
    setBusy(id);
    try {
      await supportApi.setHandled(id, handled);
      toast(handled ? 'Marked handled.' : 'Moved back to new.');
      await reload();
      onChanged();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'That did not work.', 'bad');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setPage(1);
          }}
          options={[
            {value: 'new', label: `New${data ? ` (${data.newCount})` : ''}`},
            {value: 'handled', label: 'Handled'},
            {value: 'all', label: 'All'},
          ]}
        />
        <Select
          label="Topic"
          value={topic}
          onChange={(v) => {
            setTopic(v);
            setPage(1);
          }}
          options={[{value: '', label: 'Every topic'}, ...(Object.keys(ENQUIRY_TOPIC) as EnquiryTopic[]).map((t) => ({value: t, label: ENQUIRY_TOPIC[t]}))]}
          className="w-40"
        />
        <Input icon={<Search size={14} />} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email, company or text" className="w-72" />
      </div>
      {error && <Notice tone="bad">{error.message}</Notice>}
      {data && data.enquiries.length === 0 && (
        <Card>
          <Empty icon={<Globe size={22} />} title={filter === 'new' ? 'No new enquiries' : 'No enquiries'} body="Messages from the website's Contact us form show here." />
        </Card>
      )}
      <div className="space-y-3">
        {data?.enquiries.map((e) => (
          <Card key={e.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-fg">{e.name}</span>
                  <Badge tone={e.topic === 'support' ? 'warn' : e.topic === 'demo' || e.topic === 'pricing' ? 'brand' : 'neutral'}>{ENQUIRY_TOPIC[e.topic]}</Badge>
                  {e.handledAt ? (
                    <Badge tone="good">Handled{e.handledByName ? ` by ${e.handledByName}` : ''}</Badge>
                  ) : (
                    <Badge tone="info" dot>
                      New
                    </Badge>
                  )}
                  {e.account && (
                    <Badge tone="good" title="This email signs in to RealtyVA">
                      <Building2 size={11} className="mr-0.5 inline" />
                      Customer · {e.account.organizationName}
                    </Badge>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
                  <a href={`mailto:${e.email}`} className="flex items-center gap-1 hover:underline">
                    <Mail size={12} />
                    {e.email}
                  </a>
                  {e.phone && (
                    <a href={`tel:${e.phone}`} className="flex items-center gap-1 hover:underline">
                      <Phone size={12} />
                      {e.phone}
                    </a>
                  )}
                  {e.company && (
                    <span className="flex items-center gap-1">
                      <Building2 size={12} />
                      {e.company}
                    </span>
                  )}
                  <span title={dateTime(e.createdAt)}>
                    {timeAgo(e.createdAt)}
                    {e.page ? ` · from ${e.page}` : ''}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium text-fg hover:bg-surface-2"
                  href={`mailto:${e.email}?subject=${encodeURIComponent(`Re: your message to RealtyVA (${ENQUIRY_TOPIC[e.topic]})`)}&body=${encodeURIComponent(`Hi ${e.name.split(' ')[0]},\n\n\n\n> ${e.message.split('\n').join('\n> ')}`)}`}
                >
                  <Mail size={13} /> Reply by email
                </a>
                {e.account && !e.handledAt && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Ticket size={13} />}
                    onClick={() =>
                      onOpenTicket({
                        orgId: e.account!.orgId,
                        orgName: e.account!.organizationName,
                        requesterId: e.account!.userId,
                        subject: `${ENQUIRY_TOPIC[e.topic]} question from the website`,
                        message: `Hi ${e.name.split(' ')[0]},\n\nThanks for your message. We've opened this request so we can help you here.\n\nYou wrote:\n"${e.message}"`,
                        enquiryId: e.id,
                      })
                    }
                  >
                    Open ticket
                  </Button>
                )}
                {e.handledAt ? (
                  <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} loading={busy === e.id} onClick={() => void handle(e.id, false)}>
                    Mark new
                  </Button>
                ) : (
                  <Button size="sm" icon={<Check size={13} />} loading={busy === e.id} onClick={() => void handle(e.id, true)}>
                    Mark handled
                  </Button>
                )}
              </div>
            </div>
            <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-sm break-words whitespace-pre-wrap text-fg-body">{e.message}</p>
          </Card>
        ))}
      </div>
      {data && data.total > data.pageSize && (
        <div className="mt-4 flex justify-end">
          <Pager page={page} pages={Math.ceil(data.total / data.pageSize)} go={setPage} />
        </div>
      )}
    </>
  );
};

// ------------------------------------------------------------------ saved replies

export const Macros = () => {
  const {data, error, reload} = useApiGet<Macro[]>('/admin/support/macros', 'Could not load saved replies.');
  const [editing, setEditing] = useState<Macro | 'new' | null>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const remove = (m: Macro) =>
    confirm.ask({
      title: `Delete “${m.title}”?`,
      danger: true,
      cta: 'Delete',
      body: 'Replies already sent keep their text.',
      run: async () => {
        try {
          await supportApi.deleteMacro(m.id);
          toast('Saved reply deleted.');
          await reload();
        } catch (e) {
          toast(e instanceof ApiError ? e.message : 'Could not delete it.', 'bad');
        }
      },
    });

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm text-fg-muted">Answers staff insert into a reply from the Saved replies menu. Every staff member shares them.</p>
        <Button icon={<Plus size={14} />} onClick={() => setEditing('new')}>
          New saved reply
        </Button>
      </div>
      {error && <Notice tone="bad">{error.message}</Notice>}
      {data && data.length === 0 && (
        <Card>
          <Empty icon={<Pencil size={22} />} title="No saved replies" body="Add the answers you give most often." />
        </Card>
      )}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data?.map((m) => (
          <Card key={m.id}>
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-fg">{m.title}</span>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => setEditing(m)}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => remove(m)}>
                  Delete
                </Button>
              </div>
            </div>
            <p className="mt-2 line-clamp-5 text-sm whitespace-pre-wrap text-fg-body">{m.body}</p>
            <p className="mt-2 text-xs text-fg-subtle">Updated {timeAgo(m.updatedAt)}</p>
          </Card>
        ))}
      </div>
      <MacroModal
        macro={editing}
        onClose={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null);
          await reload();
        }}
      />
      {confirm.node}
    </>
  );
};

const MacroModal = ({macro, onClose, onSaved}: {macro: Macro | 'new' | null; onClose: () => void; onSaved: () => void}) => {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  useEffect(() => {
    setTitle(macro && macro !== 'new' ? macro.title : '');
    setBody(macro && macro !== 'new' ? macro.body : '');
  }, [macro]);
  const save = async () => {
    setSaving(true);
    try {
      if (macro && macro !== 'new') await supportApi.updateMacro(macro.id, {title: title.trim(), body: body.trim()});
      else await supportApi.createMacro({title: title.trim(), body: body.trim()});
      toast('Saved reply saved.');
      onSaved();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not save it.', 'bad');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open={macro !== null}
      onClose={onClose}
      title={macro === 'new' ? 'New saved reply' : 'Edit saved reply'}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} disabled={!title.trim() || !body.trim()} onClick={() => void save()}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Name, e.g. “Card retried”" />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={8}
          maxLength={10_000}
          placeholder="The reply text"
          className="w-full resize-y rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-fg outline-none focus:border-brand-500"
        />
      </div>
    </Modal>
  );
};
