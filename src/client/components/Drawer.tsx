import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../lib/cn';
import { GlassDialog, GlassDialogContent, GlassDialogDescription, GlassDialogTitle } from './liquid-glass/glass-dialog';
import { GlassButton } from './liquid-glass/glass-button';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const DialogFooterTarget = createContext<HTMLElement | null>(null);

/**
 * Places actions in the owning dialog's fixed footer. Body components can keep their own local
 * state and handlers while the footer still sits outside the scrolling body.
 */
export function DialogFooter({ children }: { children: ReactNode }) {
  const target = useContext(DialogFooterTarget);
  if (!target) return null;
  return createPortal(children, target);
}

export interface DrawerProps {
  title: string;
  caption?: ReactNode;
  top?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  wide?: boolean;
  closeLabel?: string;
}

/**
 * Right-side drawer (task detail / approval / edit / implement / accept / self-check).
 * Focus moves into the drawer, Tab is trapped, Esc closes and focus returns to the opener.
 */
export function Drawer({
  title,
  caption,
  top,
  onClose,
  children,
  testId,
  wide = true,
  closeLabel = '关闭',
}: DrawerProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [footerEl, setFooterEl] = useState<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  // Capture the opener during the first render, before the shell marks the background inert
  // (inert blurs the focused element during commit, before passive effects run).
  const [opener] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = panelRef.current;
      if (!root) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (nodes.length === 0) return;
      const first = nodes[0] as HTMLElement;
      const last = nodes[nodes.length - 1] as HTMLElement;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (opener && opener.isConnected) opener.focus();
    };
  }, [opener]);

  return (
    <div className="fsp-drawer-overlay" data-testid={testId ? `${testId}-overlay` : undefined}>
      <button type="button" className="scrim" aria-label="关闭抽屉" tabIndex={-1} onClick={onClose} />
      <aside
        ref={panelRef}
        className={cn('drawer', wide && 'drawer-wide')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="drawer-head">
          <div className="row between drawer-head-top">
            <div className="row wrap drawer-head-meta">{top}</div>
            <GlassButton
              ref={closeRef}
              type="button"
              size="sm"
              material="clear"
              className="fsp-dialog-close"
              aria-label={closeLabel}
              icon={<X size={16} aria-hidden />}
              onClick={onClose}
            />
          </div>
          <div className="drawer-title" id={titleId}>
            {title}
          </div>
          {caption ? <div className="caption mt6">{caption}</div> : null}
        </div>
        <DialogFooterTarget.Provider value={footerEl}>
          <div className="drawer-body">{children}</div>
          <footer className="drawer-foot" ref={setFooterEl} />
        </DialogFooterTarget.Provider>
      </aside>
    </div>
  );
}

export interface ConfirmDialogProps {
  title: string;
  description: string;
  confirmLabel: string;
  tone?: 'danger' | 'default';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  testId,
  width,
}: {
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  testId?: string;
  width?: number;
}) {
  const [footerEl, setFooterEl] = useState<HTMLElement | null>(null);
  return (
    <GlassDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <GlassDialogContent
        className={cn('fsp-scope fsp-dialog', testId)}
        data-testid={testId}
        style={width ? ({ '--fsp-dialog-width': `${width}px` } as CSSProperties) : undefined}
      >
        <div className="modal-head">
          <div>
            <GlassDialogTitle>{title}</GlassDialogTitle>
            {description ? <GlassDialogDescription>{description}</GlassDialogDescription> : null}
          </div>
          <GlassButton
            size="sm"
            material="clear"
            className="fsp-dialog-close"
            aria-label="关闭"
            icon={<X size={16} aria-hidden />}
            onClick={onClose}
          />
        </div>
        <DialogFooterTarget.Provider value={footerEl}>
          <div className="modal-body">{children}</div>
          <footer className="modal-foot" ref={setFooterEl}>
            {footer}
          </footer>
        </DialogFooterTarget.Provider>
      </GlassDialogContent>
    </GlassDialog>
  );
}
