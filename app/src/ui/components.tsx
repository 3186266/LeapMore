import { useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import dialogPolyfill from 'dialog-polyfill';
import { App as NativeApp } from '@capacitor/app';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { Link } from 'react-router-dom';
import { Icon } from './Icon';
import type { IconName } from './Icon';

export const hasLocalCarAssets = __LEAPMORE_LOCAL_ASSETS__;
export const asset = (file: string) => import.meta.env.BASE_URL + 'assets/' + file;
export const value = (num: number | null | undefined, digits = 0) => num == null ? '—' : num.toFixed(digits);
export const clock = (time: number | undefined | null) =>
  time ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(time) : '—';
export const stamp = (time: number | undefined | null) =>
  time ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(time) : '—';

export function AppBar({ title, back, leading, sub, action, className = '' }: { title: ReactNode; back?: string; leading?: ReactNode; sub?: ReactNode; action?: ReactNode; className?: string }) {
  const backButton = back && <Link className="iconbtn" to={back} aria-label="返回"><Icon name="back" size={18} /></Link>;
  return <header className={'appbar ' + className}>
    {leading ? <div className="appbar-leading">{backButton}{leading}</div> : backButton}
    <div className="grow"><div className="title">{title}</div>{sub && <div className="sub">{sub}</div>}</div>{action}
  </header>;
}
export function Section({ title, children, className = '' }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={'sec ' + className}>{title && <div className="secH">{title}</div>}{children}</section>;
}
export function Row({ icon, title, sub, right, label, to, onClick, disabled, list }: {
  icon: IconName; title: string; sub?: ReactNode; right?: ReactNode; label?: string; to?: string; onClick?: () => void; disabled?: boolean; list?: boolean;
}) {
  const className = (list ? 'list-row' : 'row') + (to || onClick ? ' tap' : '');
  const inside = <><span className="ic"><Icon name={icon} size={19} /></span><span className="t">{title}{sub && <small>{sub}</small>}</span>
    <span className="v">{right}{(to || (onClick && !disabled)) && <Icon name="chevron" size={14} />}</span></>;
  if (to && !disabled) return <Link className={className} to={to} aria-label={label}>{inside}</Link>;
  if (onClick || disabled) return <button type="button" className={className} aria-label={label} disabled={disabled} onClick={onClick}>{inside}</button>;
  return <div className={className}>{inside}</div>;
}
export function Hint({ children, kind = '', icon = 'info' }: { children: ReactNode; kind?: 'warn' | 'err' | ''; icon?: IconName }) {
  return <div className={'hint ' + kind}><Icon name={icon} size={15} /><div>{children}</div></div>;
}
export function Switch({ checked, action, label, disabled }: { checked: boolean; action: () => void; label: string; disabled?: boolean }) {
  return <button type="button" className={'switch' + (checked ? ' on' : '')} role="switch" aria-checked={checked} aria-label={label} onClick={action} disabled={disabled} />;
}
export function Seg<T extends string | number>({ options, current, choose, label, disabled }: {
  options: readonly (readonly [T, ReactNode])[]; current: T; choose: (key: T) => void; label: string; disabled?: boolean;
}) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([key, caption]) =>
    <button type="button" key={key} disabled={disabled} className={key === current ? 'on' : ''} aria-pressed={key === current} onClick={() => choose(key)}>{caption}</button>
  )}</div>;
}

const androidDialogs = new Set<HTMLDialogElement>();
let backListener: Promise<PluginListenerHandle> | undefined;

function handleAndroidDialogBack(node: HTMLDialogElement) {
  if (Capacitor.getPlatform() !== 'android' || document.documentElement.classList.contains('widget-control-window')) return;
  androidDialogs.add(node);
  backListener ??= NativeApp.addListener('backButton', () => {
    const top = Array.from(androidDialogs).at(-1);
    top?.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  return () => {
    androidDialogs.delete(node);
    if (androidDialogs.size === 0) {
      void backListener?.then(listener => listener.remove()).catch(() => {});
      backListener = undefined;
    }
  };
}

let scrollUnlockQueued = false;
/** iOS WKWebView 关闭原生 <dialog> 后偶发残留滚动锁：复位焦点并强制重算页面滚动区域。 */
function unlockPageScroll() {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) active.blur();
  const view = document.querySelector<HTMLElement>('.screen > .view');
  if (!view) return;
  const top = view.scrollTop;
  view.style.overflowY = 'hidden';
  void view.offsetHeight;
  view.style.overflowY = '';
  view.scrollTop = top;
}
function scheduleScrollUnlock() {
  if (typeof window === 'undefined' || scrollUnlockQueued) return;
  scrollUnlockQueued = true;
  window.setTimeout(() => { scrollUnlockQueued = false; unlockPageScroll(); }, 0);
}

export function Sheet({ title, sub, children, close, showClose, className = '', decorated = true, dismissOnBackdrop = true, state }: {
  title: string; sub?: string; children: ReactNode; close?: () => void; showClose?: boolean; className?: string;
  decorated?: boolean; dismissOnBackdrop?: boolean; state?: string;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    dialogPolyfill.registerDialog(node);
    if (!node.open) node.showModal();
    const releaseBack = handleAndroidDialogBack(node);
    return () => { releaseBack?.(); if (node.open) node.close(); scheduleScrollUnlock(); };
  }, []);
  function dismiss() {
    const node = dialog.current;
    if (node?.open) node.close();
    scheduleScrollUnlock();
    close?.();
  }
  const sheet = <dialog className={'app-dialog scrim' + (className.includes('cmd-sheet') ? ' cmd-scrim' : '')}
    ref={dialog} aria-labelledby={id} onCancel={e => { e.preventDefault(); e.stopPropagation(); dismiss(); }} onClick={e => { if (dismissOnBackdrop && e.target === e.currentTarget) dismiss(); }}>
    <section className={'sheet ' + className} data-step={state}>
      {decorated && <div className="grabber" />}
      {showClose && close ? <header className="sheet-heading"><div>
        <h2 id={id}>{title}</h2>{sub && <div className="sub">{sub}</div>}
      </div><button type="button" className="iconbtn" aria-label="关闭" onClick={dismiss}><Icon name="x" size={20} /></button></header> : <>
        <h2 id={id} className={decorated ? '' : 'sr-only'}>{title}</h2>{sub && <div className="sub">{sub}</div>}
      </>}{children}
    </section>
  </dialog>;
  // 原生 dialog 与 polyfill 一样统一挂到 body：脱离页面滚动容器与堆叠上下文，避免 iOS 关闭后残留滚动锁。
  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}
export function SheetButtons({ cancel, action, label, cancelLabel = '取消', disabled, danger }: {
  cancel: () => void; action: () => void; label: string; cancelLabel?: string; disabled?: boolean; danger?: boolean;
}) {
  return <div className="confirm-btns"><button className="btn ghost" onClick={cancel}>{cancelLabel}</button><button className={'btn ' + (danger ? 'danger' : 'accent')} onClick={action} disabled={disabled}>{label}</button></div>;
}
