import { useMemo, useState } from 'react';
import { AppBar } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { useSetting } from '../../data/preferences';

type CareRecord = { id: string; date: string; km: number | null; items: string; cost: number | null; note: string };
type CarePlan = { nextKm?: number | null; nextDate?: string };

const emptySpot = () => ({ date: new Date().toISOString().slice(0, 10), km: '', items: '常规保养', cost: '', note: '' });

/** 车辆保养：本机保养档案（下次保养里程/日期 + 保养记录），不依赖服务端。 */
export function CarePage() {
  const m = useModelContext();
  const scope = (m.profileScope || '') + ':' + m.vehicleId;
  const [plans, setPlans] = useSetting<Record<string, CarePlan>>('carePlan', {});
  const [records, setRecords] = useSetting<Record<string, CareRecord[]>>('careRecords', {});
  const plan = plans[scope] ?? {};
  const list = useMemo(() => [...(records[scope] ?? [])].sort((a, b) => b.date.localeCompare(a.date)), [records, scope]);
  const odometer = m.current.odometer;
  const [nextKm, setNextKm] = useState(plan.nextKm != null ? String(plan.nextKm) : '');
  const [nextDate, setNextDate] = useState(plan.nextDate ?? '');
  const [planNote, setPlanNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [spot, setSpot] = useState(emptySpot);
  const [spotNote, setSpotNote] = useState('');
  const remaining = plan.nextKm != null && odometer != null ? Math.round(plan.nextKm - odometer) : null;

  function savePlan() {
    const km = nextKm.trim() === '' ? null : Number(nextKm);
    if (km !== null && (!Number.isFinite(km) || km < 0)) { setPlanNote('请输入有效的累计里程。'); return; }
    if (km === null && !nextDate) { setPlanNote('请填写下次保养里程或日期，留空不会保存计划。'); return; }
    setPlans(all => ({ ...all, [scope]: { nextKm: km, nextDate: nextDate || undefined } }));
    setPlanNote(km === null && !nextDate ? '已清除下次保养计划。' : '已保存保养计划。');
  }
  function clearPlan() {
    setNextKm(''); setNextDate('');
    setPlans(all => ({ ...all, [scope]: {} }));
    setPlanNote('已清除下次保养计划。');
  }
  function addRecord() {
    const km = spot.km.trim() === '' ? null : Number(spot.km);
    const cost = spot.cost.trim() === '' ? null : Number(spot.cost);
    if (!spot.date) { setSpotNote('请选择保养日期。'); return; }
    if (km !== null && (!Number.isFinite(km) || km < 0)) { setSpotNote('请输入有效的累计里程。'); return; }
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) { setSpotNote('请输入有效的费用。'); return; }
    const record: CareRecord = { id: 'care-' + Date.now(), date: spot.date, km, items: spot.items.trim() || '常规保养', cost, note: spot.note.trim() };
    setRecords(all => ({ ...all, [scope]: [...(all[scope] ?? []), record] }));
    setSpot(emptySpot());
    setAdding(false);
    setSpotNote('已添加保养记录。');
  }
  function removeRecord(id: string) {
    setRecords(all => ({ ...all, [scope]: (all[scope] ?? []).filter(row => row.id !== id) }));
    setSpotNote('已删除保养记录，下次保养请按新的记录重新设置。');
  }

  return <><AppBar title="车辆保养" back="/mine" sub={m.name} />
    <div className="page no-nav v14-page care-page">
      <section className="v14-card care-summary">
        <div className="v14-card-title"><span className="v14-card-title-txt"><Icon name="shield" size={16} />保养计划</span></div>
        <div className="care-odo"><small>当前累计里程</small><b className="num">{odometer == null ? '—' : Math.round(odometer).toLocaleString()}<i>km</i></b></div>
        <div className="care-next">
          {plan.nextKm != null && <span className={'v14-chip ' + (remaining != null && remaining <= 0 ? ' warn' : ' green')}><i />{remaining != null && remaining <= 0 ? '已到期' : remaining != null ? '还剩 ' + remaining + ' km' : '已设置'}</span>}
          {plan.nextDate && <span className="v14-chip blue"><Icon name="calendar" size={12} />{plan.nextDate}</span>}
          {plan.nextKm == null && !plan.nextDate && <span className="v14-chip"><i />未设置</span>}
          <small>{plan.nextKm != null ? '下次保养 ' + plan.nextKm + ' km' : plan.nextDate ? '下次保养 ' + plan.nextDate : '填写下次保养时的累计里程或日期'}</small>
        </div>
        <label className="v14-field-row"><span>下次保养累计里程</span>
          <input className="v14-field" inputMode="numeric" type="number" min={0} placeholder={odometer != null ? '当前 ' + Math.round(odometer) + ' km' : '如 75000'}
            value={nextKm} onChange={event => setNextKm(event.target.value)} /></label>
        <label className="v14-field-row"><span>下次保养日期（选填）</span>
          <input className="v14-field" type="date" value={nextDate} onChange={event => setNextDate(event.target.value)} /></label>
        <p className="v14-note">填写下次保养时的累计里程，而不是剩余里程；日期与里程先到为准。达到目标里程后会显示「已到期」。</p>
        <div className="v14-btnrow">
          <button type="button" className="v14-btn blue" onClick={savePlan}>保存保养计划</button>
          <button type="button" className="v14-btn ghost" onClick={clearPlan}>清除计划</button>
        </div>
        {planNote && <p className="tiny muted" role="status">{planNote}</p>}
      </section>
      <section className="v14-card care-records">
        <div className="v14-card-title"><span className="v14-card-title-txt"><Icon name="file" size={16} />保养记录</span>
          <button type="button" className="v14-linkbtn" onClick={() => { setAdding(!adding); setSpotNote(''); }}>{adding ? '收起' : '新增'}</button></div>
        {adding && <div className="care-form">
          <label className="v14-field-row"><span>保养日期</span>
            <input className="v14-field" type="date" value={spot.date} onChange={event => setSpot({ ...spot, date: event.target.value })} /></label>
          <label className="v14-field-row"><span>当时累计里程</span>
            <input className="v14-field" type="number" min={0} inputMode="numeric" placeholder={odometer != null ? '当前 ' + Math.round(odometer) + ' km' : 'km'}
              value={spot.km} onChange={event => setSpot({ ...spot, km: event.target.value })} /></label>
          <label className="v14-field-row"><span>保养项目</span>
            <input className="v14-field" type="text" maxLength={24} placeholder="常规保养 / 滤芯 / 刹车油"
              value={spot.items} onChange={event => setSpot({ ...spot, items: event.target.value })} /></label>
          <label className="v14-field-row"><span>费用（元，选填）</span>
            <input className="v14-field" type="number" min={0} inputMode="decimal" placeholder="实际支付金额"
              value={spot.cost} onChange={event => setSpot({ ...spot, cost: event.target.value })} /></label>
          <label className="v14-field-row"><span>备注（选填）</span>
            <input className="v14-field" type="text" maxLength={40} placeholder="如 滤芯、刹车油"
              value={spot.note} onChange={event => setSpot({ ...spot, note: event.target.value })} /></label>
          <div className="v14-btnrow"><button type="button" className="v14-btn blue" onClick={addRecord}>保存记录</button>
            <button type="button" className="v14-btn ghost" onClick={() => { setAdding(false); setSpot(emptySpot()); setSpotNote(''); }}>取消</button></div>
        </div>}
        {spotNote && <p className="tiny muted" role="status">{spotNote}</p>}
        {list.length === 0 ? <p className="v14-note">暂无保养记录。</p> : <ul className="care-list">
          {list.map(row => <li key={row.id} className="care-row">
            <div className="care-row-main">
              <b>{row.items}</b>
              <small>{row.date}{row.km != null ? ' · ' + Math.round(row.km).toLocaleString() + ' km' : ''}{row.cost != null ? ' · ¥' + row.cost : ''}</small>
              {row.note && <small className="muted">{row.note}</small>}
            </div>
            <button type="button" className="v14-linkbtn danger" aria-label={'删除 ' + row.date + ' 保养记录'} onClick={() => removeRecord(row.id)}>删除</button>
          </li>)}
        </ul>}
        <p className="v14-note">保养记录只保存在本机，不影响车辆和账号数据。</p>
      </section>
    </div></>;
}
