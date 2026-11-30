import { Link } from 'react-router-dom';
import { useModelContext } from '../context';
import { AppBar } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/Icon';

const windowNames = ['左前', '右前', '左后', '右后'] as const;
const doorNames = ['左前', '右前', '左后', '右后'] as const;

function stateLabel(open: boolean | null | undefined) {
  return open === null || open === undefined ? '状态未知' : open ? '打开' : '关闭';
}

function stateClass(open: boolean | null | undefined) {
  return open === true ? 'open' : open === false ? 'closed' : 'unknown';
}

function doorSummary(doors: (boolean | null)[], trunk: boolean | null) {
  const all = [...doors, trunk];
  if (all.some(value => value === true)) return '有车门未关';
  if (all.every(value => value === false)) return '全部关闭';
  return '状态未知';
}

/** 首页常驻的门窗状态卡片，不折叠、不收纳到控制页。 */
export function SealsCard() {
  const model = useModelContext();
  const current = model.current;
  const windows = current.windowStates ?? [null, null, null, null];
  const doors = current.doors ?? [null, null, null, null];
  const summary = doorSummary(doors, current.trunkOpen);
  const windowSummary = windows.every(value => value === false) ? '全部关闭' :
    windows.some(value => value === true) ? '有车窗未关' : '状态未知';

  return <section className="card seals-card" aria-label="车门车窗状态">
    <div className="seals-card-head">
      <div className="seals-card-title"><strong>车门车窗</strong><span className={stateClass(summary === '状态未知' ? null : summary === '有车门未关')}>{summary}</span></div>
      <div className="seals-card-tools">
        <button className="seals-card-refresh" aria-label="刷新车况" disabled={model.refreshing} onClick={() => void model.refresh(true)}>
          <Icon name="refresh" size={16} />
        </button>
        <Link className="seals-card-more" to="/vehicle-status">详情</Link>
      </div>
    </div>
    <div className="seals-card-section">
      <div className="seals-card-label">车窗 <small>{windowSummary}</small></div>
      <div className="seals-card-grid">{windows.map((open, index) =>
        <div className={'seals-cell ' + stateClass(open)} key={windowNames[index]}>
          <Icon name="sideWindow" size={16} /><span>{windowNames[index]}</span><b>{stateLabel(open)}</b>
        </div>)}</div>
    </div>
    <div className="seals-card-section">
      <div className="seals-card-label">车门 <small>{summary}</small></div>
      <div className="seals-card-grid">{doors.map((open, index) =>
        <div className={'seals-cell ' + stateClass(open)} key={doorNames[index]}>
          <Icon name={open === true ? 'doorUnlock' : 'doorLock'} size={16} /><span>{doorNames[index]}</span><b>{stateLabel(open)}</b>
        </div>)}</div>
      <div className={'seals-cell seals-trunk-cell ' + stateClass(current.trunkOpen)}>
        <Icon name="tailgate" size={16} /><span>后备箱</span><b>{stateLabel(current.trunkOpen)}</b>
      </div>
    </div>
  </section>;
}

export function VehicleSeals() {
  const model = useModelContext();
  const current = model.current;
  const windows = current.windowStates ?? [null, null, null, null];
  const doors = current.doors ?? [null, null, null, null];
  const summary = doorSummary(doors, current.trunkOpen);
  const anyOpen = doors.some(value => value === true) || current.trunkOpen === true;
  const allClosed = [...doors, current.trunkOpen].every(value => value === false);
  const windowSummary = windows.every(value => value === false) ? '全部关闭' :
    windows.some(value => value === true) ? '有车窗未关' : '状态未知';

  const windowCard = (index: number) => {
    const open = windows[index];
    return <div className={'seal-window ' + stateClass(open)} key={windowNames[index]}>
      <span className="seal-icon"><Icon name="sideWindow" size={20} /></span>
      <span className="seal-meta"><small>{windowNames[index]}</small><b>{stateLabel(open)}</b></span>
    </div>;
  };
  const doorItem = (index: number) => {
    const open = doors[index];
    const icon: IconName = open === true ? 'doorUnlock' : 'doorLock';
    return <div className={'seal-door ' + stateClass(open)} key={doorNames[index]}>
      <Icon name={icon} size={20} />
      <span><small>{doorNames[index]}</small><b>{stateLabel(open)}</b></span>
    </div>;
  };

  return <div className="page no-nav seal-page">
    <AppBar title="车门车窗" back="/home" action={
      <button className="seal-refresh" aria-label="刷新车况" disabled={model.refreshing} onClick={() => void model.refresh(true)}>
        <Icon name="refresh" size={18} />
      </button>
    } />
    <p className="seal-tip">状态来自零跑车辆上报，控车成功后会自动回读刷新。</p>
    <section className="seal-sec">
      <h2>车窗状态 <small>{windowSummary}</small></h2>
      <div className="seal-grid">{windowNames.map((_, index) => windowCard(index))}</div>
    </section>
    <section className="seal-sec">
      <h2>车门状态</h2>
      <div className="seal-panel">
        <div className="seal-summary">
          <div><strong className={stateClass(anyOpen ? true : allClosed ? false : null)}>{summary}</strong><span>含四门与后尾箱</span></div>
          <Icon name="car" size={48} />
        </div>
        <div className="seal-divider" />
        <div className="seal-doors">{doorNames.map((_, index) => doorItem(index))}</div>
        <div className={'seal-trunk ' + stateClass(current.trunkOpen)}>
          <span className="seal-trunk-ic"><Icon name="tailgate" size={20} /></span>
          <span>后尾箱</span><b>{stateLabel(current.trunkOpen)}</b>
        </div>
      </div>
    </section>
  </div>;
}
