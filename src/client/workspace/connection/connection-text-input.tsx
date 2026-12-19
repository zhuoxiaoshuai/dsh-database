import {useState} from 'react'
import type {ConnectionTextImporter,ImportResult} from '../../../shared/connection-text.ts'
/** 导入命令快速填入：单行输入 + 同行解析按钮，常驻卡片首行；标签内联，不占一整行。 */
export function ConnectionTextInput({importer,apply}:{importer:ConnectionTextImporter;apply:(r:ImportResult)=>void}){
 const [text,setText]=useState(''),[message,setMessage]=useState('')
 return <div className="db-form-import"><label className="db-form-import-field"><span>导入命令</span><input aria-label="导入命令" value={text} maxLength={16384} autoComplete="off" spellCheck={false} placeholder={importer.example} onChange={e=>{setText(e.target.value);setMessage('')}}/></label><button type="button" className="db-btn" onClick={()=>{try{const r=importer.parse(text.trim());apply(r);setText('');setMessage(r.missing.length?'请补充：'+r.missing.join('、'):'已填入连接信息。')}catch(e){setMessage(e instanceof Error?e.message:'解析失败。')}}}>解析填入</button>{message&&<p role="status">{message}</p>}</div>
}
