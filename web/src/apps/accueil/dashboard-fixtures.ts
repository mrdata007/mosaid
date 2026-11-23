// In-memory personal boards for the demo transport, UI tests and Playwright.
import { dashboardsCreate, dashboardsDelete, dashboardsList, dashboardsRename, dashboardsReorder, dashboardsReset, dashboardsSaveLayout, dashboardsSelect } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { editLayout, type Board, type Boards } from './layout';
import { TILE_ORDER } from './logic';

export function dashboardFixtures(): FixtureEntry[] {
  const defaults = () => TILE_ORDER.map(tile => ({ tile, size:(tile === 'tenders' ? 'w' : ['reco','purchases'].includes(tile) ? 'm' : 's') as 's'|'m'|'w' }));
  const initial = '00000000-0000-4000-8000-000000000121';
  const state: Boards = { activeId:initial, dashboards:[{id:initial,name:'Accueil',defaultName:true,icon:null,position:0,version:1,layout:defaults(),defaultPresentation:true}] };
  const applied = new Set<string>();
  const board = (id: string) => state.dashboards.find(d => d.id === id)!;
  const snapshot = () => structuredClone(state);
  const once = (event:string, write:() => void) => { if (!applied.has(event)) { write(); applied.add(event); } return snapshot(); };
  const versioned = (id:string,version:number,event:string,write:(b:Board) => void) => {
    const current = board(id);
    if (!current) return {status:404,body:{code:'not_found'}};
    if (!applied.has(event) && version !== current.version) return {status:409,body:{code:'conflict',version:current.version,layout:current.layout}};
    return {status:200,body:{data:once(event,() => { write(current); current.version++; })}};
  };
  return [
    fixture(dashboardsList,snapshot),
    fixture(dashboardsCreate,i => once(i.clientEventId,() => {
      const id = crypto.randomUUID();
      state.dashboards.push({id,name:i.name,icon:i.icon ?? null,position:state.dashboards.length,version:1,layout:[],defaultPresentation:false});
      state.activeId = id;
    })),
    fixture(dashboardsSelect,i => once(i.clientEventId,() => { state.activeId=i.id; })),
    fixture(dashboardsRename,i => once(i.clientEventId,() => { Object.assign(board(i.id),{name:i.name,defaultName:false,icon:i.icon}); })),
    fixture(dashboardsReorder,i => once(i.clientEventId,() => { state.dashboards=i.ids.map((id,position) => ({...board(id),position})); })),
    fixture(dashboardsDelete,i => once(i.clientEventId,() => {
      const index=state.dashboards.findIndex(b => b.id===i.id);
      state.dashboards.splice(index,1);
      state.dashboards.forEach((b,pos) => { b.position=pos; });
      if (state.activeId === i.id) state.activeId=state.dashboards[Math.min(index,state.dashboards.length-1)]!.id;
    })),
    {op:dashboardsSaveLayout,answer:input => {
      const i=dashboardsSaveLayout.input.parse(input);
      return versioned(i.id,i.version,i.clientEventId,b => { b.layout=i.edits.reduce(editLayout,b.layout); b.defaultPresentation=false; });
    }},
    {op:dashboardsReset,answer:input => {
      const i=dashboardsReset.input.parse(input);
      return versioned(i.id,i.version,i.clientEventId,b => { b.layout=defaults(); b.defaultPresentation=true; });
    }},
  ];
}
