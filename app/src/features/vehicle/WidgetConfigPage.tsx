import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Icon } from '../../ui/Icon';
import { useSetting } from '../../data/preferences';
import { pickCarImage } from '../settings/carImage';
import { useModelContext } from '../context';

/** 小组件配置页：控制按钮、背景文字与车辆图片。 */
export function WidgetConfigPage() {
  const m = useModelContext();
  const navigate = useNavigate();
  const [savedText, setSavedText] = useSetting<string>('widgetBgText', 'LEAP');
  const [carImage, setCarImage] = useSetting<string>('homeCarImage', '');
  const [draft, setDraft] = useState(savedText || 'LEAP');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function choose(file: File) {
    setBusy(true); setNote('');
    try { setCarImage(await pickCarImage(file)); setNote('已更换车辆图片'); }
    catch (error) { setNote(error instanceof Error ? error.message : '无法读取图片。'); }
    finally { setBusy(false); }
  }
  return <>
    <header className="v14-nav">
      <button type="button" className="v14-nav-back" aria-label="返回" onClick={() => navigate(-1)}><Icon name="back" size={20} /></button>
      <b>小组件配置</b>
      <button type="button" className="v14-nav-done" onClick={() => navigate('/widgets?from=mine')}>完成</button>
    </header>
    <div className="page v14-page">
      <section className="v14-card">
        <div className="v14-card-title blue"><span className="v14-card-title-txt"><Icon name="chart" size={16} />控制按钮</span></div>
        <p className="v14-note">为中号、大号和车辆大图设置四个快捷操作。</p>
        <Link className="v14-rowlink inner" to="/quick-controls">
          <span className="v14-icon blue"><Icon name="gear" size={18} /></span>
          <span className="v14-rowlink-txt"><b>配置控制按钮</b><small>独立配置 · 实时预览 · 长按排序</small></span>
          <span className="v14-rowlink-right"><Icon name="chevron" size={15} /></span>
        </Link>
      </section>
      <section className="v14-card">
        <div className="v14-card-title blue"><span className="v14-card-title-txt"><Icon name="edit" size={16} />背景文字</span></div>
        <input className="v14-field" aria-label="背景文字" maxLength={16} placeholder="LEAP" value={draft}
          onChange={event => setDraft(event.target.value)} />
        <p className="v14-note">留空会恢复默认 LEAP，最多 16 个字符。</p>
        <div className="v14-btnrow">
          <button type="button" className="v14-btn blue" onClick={() => {
            const next = draft.trim().slice(0, 16) || 'LEAP';
            setSavedText(next); setDraft(next); setNote('已保存背景文字');
          }}>保存文字</button>
          <button type="button" className="v14-btn ghost" onClick={() => { setSavedText('LEAP'); setDraft('LEAP'); setNote('已恢复默认背景文字'); }}>恢复默认</button>
        </div>
      </section>
      <section className="v14-card">
        <div className="v14-card-title green"><span className="v14-card-title-txt"><Icon name="car" size={16} />车辆图片</span></div>
        <div className="v14-imgbox">{carImage ? <img src={carImage} alt="车辆图片" /> :
          <div className="v14-imgdefault">
            <span className="v14-imgcar"><Icon name="car" size={54} /></span>
            <small>{m.vehicle ? (m.vehicle.nickname || m.vehicle.model) + ' · 车模图片' : '车辆图片'}</small>
          </div>}</div>
        <div className="v14-btnrow">
          <label className={'v14-btn blue' + (busy ? ' disabled' : '')}><Icon name="layout" size={15} />
            <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
              onChange={event => { const file = event.target.files?.[0]; if (file) void choose(file); event.target.value = ''; }} />{busy ? '正在读取…' : '选择图片'}</label>
          <button type="button" className="v14-btn ghost" disabled={!carImage} onClick={() => { setCarImage(''); setNote('已恢复默认车辆图片'); }}>恢复默认</button>
        </div>
        <p className="v14-note">{carImage ? '当前使用自定义车辆图片。' : '当前使用 API 提供的车辆图片。'}</p>
      </section>
      {note && <p className="tiny muted" role="status">{note}</p>}
      <p className="tiny muted">背景文字与车辆图片会同时用于首页续航卡片和桌面小组件预览。</p>
    </div>
  </>;
}
