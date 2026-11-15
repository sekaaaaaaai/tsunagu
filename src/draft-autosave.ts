export type DraftFields = {
  name:string;company:string;department:string;role:string;email:string;phone:string;
  metOn:string;tag:string;note:string;
};
export type ServerDraft = {
  id:string;cardId:string|null;cardVersion:number|null;fields:DraftFields;
  version:number;updatedAt:string;
};
export type DraftStatus = 'idle'|'waiting'|'saving'|'saved'|'error';
type Requester = <T>(path:string, options?:RequestInit)=>Promise<T>;
type Payload = Pick<ServerDraft,'id'|'cardId'|'cardVersion'|'fields'>;

/** One in-memory draft session. All writes and the final removal share a queue. */
export class DraftAutosave {
  private current:Payload|null=null;
  private version=0;
  private revision=0;
  private savedRevision=0;
  private enabled=false;
  private failed=false;
  private closing=false;
  private timer:ReturnType<typeof setTimeout>|undefined;
  private pending:Promise<void>|null=null;
  status:DraftStatus='idle';
  constructor(private request:Requester,private notify:(status:DraftStatus,error?:unknown)=>void){}
  private state(status:DraftStatus,error?:unknown){this.status=status;this.notify(status,error);}
  private cancelTimer(){if(this.timer)clearTimeout(this.timer);this.timer=undefined;}
  async begin(payload:Payload,version=0){
    await this.pause();
    this.current={...payload,fields:{...payload.fields}};this.version=version;
    this.revision=0;this.savedRevision=0;this.failed=false;this.closing=false;this.enabled=true;
    this.state(version?'saved':'idle');
  }
  update(fields:DraftFields){
    if(!this.current||this.closing)return;
    this.current={...this.current,fields:{...fields}};this.revision++;
    this.schedule();
  }
  updateCard(cardId:string,cardVersion:number){
    if(!this.current||this.closing)return;
    this.current={...this.current,cardId,cardVersion};this.revision++;this.schedule();
  }
  private schedule(){
    this.cancelTimer();
    if(!this.enabled||this.failed)return;
    this.state('waiting');
    this.timer=setTimeout(()=>{void this.flush().catch(()=>{});},700);
  }
  private async write(){
    if(!this.current||this.savedRevision===this.revision)return;
    const payload={...this.current,fields:{...this.current.fields}}, revision=this.revision;
    this.state('saving');
    let result:{draft:ServerDraft};
    try{
      result=await this.request<{draft:ServerDraft}>('/api/draft',{
        method:'PUT',headers:{'Content-Type':'application/json','If-Match':String(this.version)},
        body:JSON.stringify(payload),keepalive:true,
      });
    }catch(error){
      // A response can be lost after commit. A read may confirm that exact write;
      // a different draft or different contents are never silently overwritten.
      let confirmed:ServerDraft|null=null;
      try{confirmed=(await this.request<{draft:ServerDraft|null}>('/api/draft')).draft;}catch{}
      if(confirmed?.id===payload.id&&confirmed.cardId===payload.cardId&&confirmed.cardVersion===payload.cardVersion&&Object.keys(payload.fields).every(key=>confirmed!.fields[key as keyof DraftFields]===payload.fields[key as keyof DraftFields]))result={draft:confirmed};
      else{this.failed=true;this.state('error',error);throw error;}
    }
    this.version=result.draft.version;this.savedRevision=revision;this.failed=false;
    this.state(this.revision===revision?'saved':'waiting');
  }
  flush():Promise<void>{
    this.cancelTimer();
    if(this.pending)return this.pending;
    if(this.closing)return Promise.resolve();
    this.failed=false;
    const work=(async()=>{
      while(!this.closing&&this.current&&this.savedRevision!==this.revision)await this.write();
    })();
    this.pending=work;
    void work.then(()=>{if(this.pending===work)this.pending=null;},()=>{if(this.pending===work)this.pending=null;});
    return work;
  }
  async pause(){
    this.enabled=false;this.cancelTimer();
    if(this.pending)await this.pending;
  }
  resume(){this.closing=false;this.enabled=true;if(this.savedRevision!==this.revision)this.schedule();}
  async remove(){
    this.closing=true;
    await this.pause();
    if(this.current&&this.version){
      const id=this.current.id;
      try{await this.request('/api/draft',{method:'DELETE',headers:{'If-Match':String(this.version),'X-Draft-Id':id},keepalive:true});}
      catch(error){
        let absent=false;try{absent=(await this.request<{draft:ServerDraft|null}>('/api/draft')).draft===null;}catch{}
        if(!absent){this.failed=true;this.state('error',error);throw error;}
      }
    }
    this.current=null;this.version=0;this.revision=0;this.savedRevision=0;this.closing=false;this.state('idle');
  }
  get dirty(){return this.savedRevision!==this.revision||Boolean(this.pending);}
  get id(){return this.current?.id||null;}
}
