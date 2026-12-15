import {AlertTriangle, Check, CheckCircle2, ChevronDown, Copy, Info, Loader2, X, XCircle} from 'lucide-react';
import {createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {cx, initials} from '@/lib/format';

/* ---------------------------------------------------------------- Card */

export const Card = ({className, children, pad = true}: {className?: string; children: ReactNode; pad?: boolean}) => (
  <section className={cx('rounded-xl border border-line bg-surface shadow-card', pad && 'p-5', className)}>{children}</section>
);

export const CardHeader = ({title, sub, right}: {title: ReactNode; sub?: ReactNode; right?: ReactNode}) => (
  <header className="mb-4 flex items-start justify-between gap-3">
    <div className="min-w-0">
      <h2 className="text-[15px] font-semibold text-fg">{title}</h2>
      {sub && <p className="mt-0.5 text-[13px] text-fg-subtle">{sub}</p>}
    </div>
    {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
  </header>
);

export const PageHeader = ({title, sub, actions}: {title: string; sub?: ReactNode; actions?: ReactNode}) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div>
      <h1 className="text-2xl font-bold tracking-tight text-fg">{title}</h1>
      {sub && <p className="mt-1 text-sm text-fg-muted">{sub}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

/* -------------------------------------------------------------- Button */

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export const Button = ({
  variant = 'secondary',
  size = 'md',
  icon,
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {variant?: BtnVariant; size?: 'sm' | 'md'; icon?: ReactNode; loading?: boolean}) => (
  <button
    {...rest}
    disabled={rest.disabled || loading}
    className={cx(
      'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
      size === 'sm' ? 'h-8 px-2.5 text-[13px]' : 'h-9 px-3.5 text-sm',
      variant === 'primary' && 'bg-brand-600 text-white hover:bg-brand-700',
      variant === 'secondary' && 'border border-line bg-surface-2 text-fg hover:border-line-strong hover:bg-surface-3',
      variant === 'ghost' && 'text-fg-muted hover:bg-surface-3 hover:text-fg',
      variant === 'danger' && 'bg-bad text-white hover:opacity-90',
      className,
    )}
  >
    {loading ? <Loader2 size={15} className="animate-spin" /> : icon}
    {children}
  </button>
);

export const IconButton = ({label, children, className, ...rest}: ButtonHTMLAttributes<HTMLButtonElement> & {label: string}) => (
  <button
    {...rest}
    aria-label={label}
    title={label}
    className={cx('inline-flex size-9 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg', className)}
  >
    {children}
  </button>
);

/* --------------------------------------------------------------- Badge */

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'brand' | 'neutral';
const TONE: Record<Tone, string> = {
  good: 'bg-good-soft text-good-ink',
  warn: 'bg-warn-soft text-warn-ink',
  bad: 'bg-bad-soft text-bad-ink',
  info: 'bg-info-soft text-info-ink',
  brand: 'bg-brand-soft text-brand-ink',
  neutral: 'bg-surface-3 text-fg-muted',
};
const DOT: Record<Tone, string> = {good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', info: 'bg-info', brand: 'bg-brand-500', neutral: 'bg-fg-subtle'};

export const Badge = ({tone = 'neutral', dot, children, className, title}: {tone?: Tone; dot?: boolean; children: ReactNode; className?: string; title?: string}) => (
  <span title={title} className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONE[tone], className)}>
    {dot && <span className={cx('size-1.5 rounded-full', DOT[tone])} />}
    {children}
  </span>
);

/** Status with icon + label, so state never rides on colour alone. */
export const StatusPill = ({tone, children}: {tone: 'good' | 'warn' | 'bad' | 'info' | 'neutral'; children: ReactNode}) => {
  const Icon = tone === 'good' ? CheckCircle2 : tone === 'warn' ? AlertTriangle : tone === 'bad' ? XCircle : Info;
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONE[tone])}>
      <Icon size={12} strokeWidth={2.5} />
      {children}
    </span>
  );
};

/* -------------------------------------------------------------- Avatar */

const AV = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s7)', 'var(--s5)', 'var(--s6)'];
export const Avatar = ({name, size = 32, square}: {name: string; size?: number; square?: boolean}) => {
  const h = [...name].reduce((n, c) => n + c.charCodeAt(0), 0);
  return (
    <span
      aria-hidden
      className={cx('inline-flex shrink-0 items-center justify-center font-semibold text-white', square ? 'rounded-lg' : 'rounded-full')}
      style={{width: size, height: size, fontSize: size * 0.38, background: AV[h % AV.length]}}
    >
      {initials(name)}
    </span>
  );
};

/* ------------------------------------------------------- Inputs & toggles */

export const Input = ({icon, className, ...rest}: React.InputHTMLAttributes<HTMLInputElement> & {icon?: ReactNode}) => (
  <label className={cx('flex h-9 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-sm transition-colors focus-within:border-brand-500', className)}>
    {icon && <span className="text-fg-subtle">{icon}</span>}
    <input {...rest} className="h-full min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-subtle" />
  </label>
);

export const Select = <T extends string>({value, onChange, options, label, className}: {value: T; onChange: (v: T) => void; options: {value: T; label: string}[]; label: string; className?: string}) => (
  <label className={cx('relative flex h-9 items-center rounded-lg border border-line bg-surface-2 text-sm hover:border-line-strong', className)}>
    <span className="sr-only">{label}</span>
    <select value={value} onChange={(e) => onChange(e.target.value as T)} className="h-full w-full cursor-pointer appearance-none bg-transparent pr-8 pl-3 text-fg outline-none">
      {options.map((o) => (
        <option key={o.value} value={o.value} className="bg-surface">
          {o.label}
        </option>
      ))}
    </select>
    <ChevronDown size={14} className="pointer-events-none absolute right-2.5 text-fg-subtle" />
  </label>
);

export const Toggle = ({checked, onChange, label}: {checked: boolean; onChange: (v: boolean) => void; label: string}) => (
  <button
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={cx('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors', checked ? 'bg-brand-600' : 'bg-line-strong')}
  >
    <span className={cx('inline-block size-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
  </button>
);

export const Segmented = <T extends string>({value, onChange, options}: {value: T; onChange: (v: T) => void; options: {value: T; label: string}[]}) => (
  <div role="tablist" className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
    {options.map((o) => (
      <button
        key={o.value}
        role="tab"
        aria-selected={value === o.value}
        onClick={() => onChange(o.value)}
        className={cx('h-7 rounded-md px-2.5 text-[13px] font-medium transition-colors', value === o.value ? 'bg-surface text-fg shadow-card' : 'text-fg-muted hover:text-fg')}
      >
        {o.label}
      </button>
    ))}
  </div>
);

export const Tabs = <T extends string>({value, onChange, tabs}: {value: T; onChange: (v: T) => void; tabs: {value: T; label: string; count?: number}[]}) => (
  <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line">
    {tabs.map((t) => (
      <button
        key={t.value}
        role="tab"
        aria-selected={value === t.value}
        onClick={() => onChange(t.value)}
        className={cx(
          '-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors',
          value === t.value ? 'border-brand-500 text-fg' : 'border-transparent text-fg-muted hover:text-fg',
        )}
      >
        {t.label}
        {t.count !== undefined && <span className="rounded-full bg-surface-3 px-1.5 text-[11px] text-fg-muted tnum">{t.count}</span>}
      </button>
    ))}
  </div>
);

export const Progress = ({value, max = 100, tone}: {value: number; max?: number; tone?: 'good' | 'warn' | 'bad'}) => {
  const p = Math.min(100, (value / max) * 100);
  const t = tone ?? (p >= 95 ? 'bad' : p >= 80 ? 'warn' : 'good');
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx('h-full rounded-full', t === 'good' ? 'bg-brand-500' : t === 'warn' ? 'bg-warn' : 'bg-bad')} style={{width: `${p}%`}} />
    </div>
  );
};

export const Empty = ({icon, title, body}: {icon: ReactNode; title: string; body?: string}) => (
  <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
    <div className="mb-3 flex size-11 items-center justify-center rounded-xl bg-surface-3 text-fg-subtle">{icon}</div>
    <p className="font-medium text-fg">{title}</p>
    {body && <p className="mt-1 max-w-sm text-sm text-fg-subtle">{body}</p>}
  </div>
);

/** A small copy icon beside a value. It turns into a green tick for a moment once copied; no toast. */
export const CopyButton = ({value, label, children}: {value: string; label: string; children?: ReactNode}) => {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(value).then(
          () => setCopied(true),
          () => undefined,
        )
      }
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 rounded-md transition-colors',
        children ? 'font-mono text-xs text-fg-body hover:text-fg' : 'size-6 justify-center hover:bg-surface-3',
        copied ? 'text-good-ink' : children ? '' : 'text-fg-subtle hover:text-fg',
      )}
      title={copied ? 'Copied' : `Copy ${label.toLowerCase()}`}
      aria-label={copied ? 'Copied' : `Copy ${label.toLowerCase()}`}
    >
      {children}
      {copied ? <Check size={13} className="text-good-ink" /> : <Copy size={12} />}
    </button>
  );
};

export const KV = ({k, children}: {k: string; children: ReactNode}) => (
  <div className="flex items-center justify-between gap-4 py-2 text-sm">
    <span className="text-fg-subtle">{k}</span>
    <span className="text-right text-fg">{children}</span>
  </div>
);

/* ------------------------------------------------------- Drawer & Modal */

const useEsc = (open: boolean, onClose: () => void) => {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
};

export const Drawer = ({open, onClose, title, sub, children, footer, width = 560}: {open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number}) => {
  useEsc(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div className="anim-fade absolute inset-0 bg-overlay backdrop-blur-[2px]" onClick={onClose} />
      <aside role="dialog" aria-modal className="anim-slide absolute top-0 right-0 flex h-full w-full flex-col border-l border-line bg-surface shadow-2xl" style={{maxWidth: width}}>
        <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div className="min-w-0">
            <div className="text-lg font-semibold text-fg">{title}</div>
            {sub && <div className="mt-0.5 text-sm text-fg-subtle">{sub}</div>}
          </div>
          <IconButton label="Close" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-6 py-3">{footer}</footer>}
      </aside>
    </div>,
    document.body,
  );
};

export const Modal = ({open, onClose, title, children, footer}: {open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode}) => {
  useEsc(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh]">
      <div className="anim-fade absolute inset-0 bg-overlay backdrop-blur-[2px]" onClick={onClose} />
      <div role="dialog" aria-modal className="anim-pop relative w-full max-w-md rounded-xl border border-line bg-surface shadow-2xl">
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="font-semibold text-fg">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </header>
        <div className="px-5 py-4 text-sm text-fg-body">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
};

/** One confirm dialog for destructive actions across the app. */
export const useConfirm = () => {
  const [state, setState] = useState<{title: string; body: ReactNode; cta: string; danger?: boolean; run: () => void} | null>(null);
  const ask = useCallback((c: NonNullable<typeof state>) => setState(c), []);
  const node = (
    <Modal
      open={!!state}
      onClose={() => setState(null)}
      title={state?.title ?? ''}
      footer={
        <>
          <Button variant="ghost" onClick={() => setState(null)}>
            Cancel
          </Button>
          <Button
            variant={state?.danger ? 'danger' : 'primary'}
            onClick={() => {
              state?.run();
              setState(null);
            }}
          >
            {state?.cta}
          </Button>
        </>
      }
    >
      {state?.body}
    </Modal>
  );
  return {ask, node};
};

/* --------------------------------------------------------------- Menu */

export const Menu = ({trigger, items, align = 'right'}: {trigger: (toggle: () => void) => ReactNode; items: ({label: string; icon?: ReactNode; onClick: () => void; danger?: boolean} | 'sep')[]; align?: 'left' | 'right'}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  useEsc(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative" onClick={(e) => e.stopPropagation()}>
      {trigger(() => setOpen((o) => !o))}
      {open && (
        <div role="menu" className={cx('anim-pop absolute z-40 mt-1 min-w-48 rounded-lg border border-line bg-surface p-1 shadow-2xl', align === 'right' ? 'right-0' : 'left-0')}>
          {items.map((it, i) =>
            it === 'sep' ? (
              <div key={i} className="my-1 h-px bg-line" />
            ) : (
              <button
                key={it.label}
                role="menuitem"
                onClick={() => {
                  it.onClick();
                  setOpen(false);
                }}
                className={cx('flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm', it.danger ? 'text-bad-ink hover:bg-bad-soft' : 'text-fg-body hover:bg-surface-3 hover:text-fg')}
              >
                {it.icon && <span className="opacity-80">{it.icon}</span>}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
};

export const Popover = ({trigger, children}: {trigger: (toggle: () => void) => ReactNode; children: ReactNode}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  useEsc(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      {trigger(() => setOpen((o) => !o))}
      {open && <div className="anim-pop absolute right-0 z-40 mt-1 rounded-xl border border-line bg-surface p-3 shadow-2xl">{children}</div>}
    </div>
  );
};

/* --------------------------------------------------------------- Toasts */

type Toast = {id: number; msg: string; tone: 'good' | 'bad' | 'info'};
const ToastCtx = createContext<(msg: string, tone?: Toast['tone']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export const ToastProvider = ({children}: {children: ReactNode}) => {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((msg: string, tone: Toast['tone'] = 'good') => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, {id, msg, tone}]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {createPortal(
        <div aria-live="polite" className="fixed right-4 bottom-4 z-[60] flex flex-col gap-2">
          {list.map((t) => (
            <div key={t.id} className="anim-pop flex items-center gap-2.5 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-fg shadow-2xl">
              {t.tone === 'good' ? <Check size={16} className="text-good-ink" /> : t.tone === 'bad' ? <XCircle size={16} className="text-bad-ink" /> : <Info size={16} className="text-info-ink" />}
              {t.msg}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastCtx.Provider>
  );
};
