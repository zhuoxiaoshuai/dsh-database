import {ResourceError} from './resource-error.tsx'
/** Request feedback is independent from rendered content; refresh never replaces it. */
export function ResourceReadState({busy,error,hasContent=false}:{busy?:boolean;error?:string;hasContent?:boolean}) {
 return <>{busy&&<p role="status">正在刷新…</p>}{error&&<ResourceError message={hasContent?`${error}；已有数据为上次结果。`:error}/>}</>
}
