import {forwardRef, useEffect, useImperativeHandle, useRef} from 'react'
import {EditorState, Compartment} from '@codemirror/state'
import {EditorView, lineNumbers} from '@codemirror/view'
import {isolateHistory} from '@codemirror/commands'
import {textEditorExtensions} from '../workspace/parts/controls/text-editor-extensions.ts'
import {editorSearchExtensions, openEditorSearch} from '../workspace/parts/controls/editor-search.ts'
import {json} from '@codemirror/lang-json'
import {yaml} from '@codemirror/lang-yaml'
import {xml} from '@codemirror/lang-xml'
import {html} from '@codemirror/lang-html'
import {normalizeNacosConfigType,nacosConfigValidationNote} from '../../shared/nacos-config-types.mjs'
import {StreamLanguage} from '@codemirror/language'
import {workbenchHighlighting, workbenchEditorTheme} from '../workspace/parts/theme/editor-theme.ts'
import {useEditorHost, hasUserTextChange} from '../workspace/parts/hooks/editor-host.ts'
import {TextDiff, type TextDiffIssue} from '../workspace/parts/layout/text-diff.tsx'
import {indentGuides} from '../workspace/parts/controls/indent-guides.ts'
const properties = StreamLanguage.define({token(stream) {if (stream.sol() && stream.match(/\s*[#!].*/)) return 'comment'; if (stream.sol() && stream.match(/[^:=]+(?=[:=])/)) return 'propertyName'; stream.next(); return null}})
function configLanguage(type:string) {
  switch(normalizeNacosConfigType(type)) {case 'json':return json();case 'yaml':return yaml();case 'xml':return xml();case 'html':return html();case 'properties':return properties;default:return []}
}
export type ConfigEditorHandle = {applyFormat(text: string): void; openSearch(replace?: boolean): void}
export const ConfigEditor = forwardRef<ConfigEditorHandle, {value: string; type: string; readOnly?: boolean; focusRequest?:number; onChange(value: string): void}>(function ConfigEditor(props, ref) {
  const readOnly=useRef(new Compartment())
  const language=useRef(new Compartment())
  const search=useRef(new Compartment())
  const languageExtensions=()=>configLanguage(props.type)
  // 只读正文没有 contenteditable，默认也无法聚焦；补 tabindex=-1 让点正文能拿焦点，Ctrl+F 才收得到。
  const readonlyExtensions=()=>[EditorState.readOnly.of(!!props.readOnly),EditorView.editable.of(!props.readOnly),...(props.readOnly?[EditorView.contentAttributes.of({tabindex:'-1'})]:[])]
  // 只读正文（详情/历史上查看）只保留查找：替换入口会真的改写文档，必须随 readOnly 一起撤掉。
  const {root,view} = useEditorHost(props,current => ({extensions:[search.current.of(editorSearchExtensions({replace:!props.readOnly})),lineNumbers(),...textEditorExtensions('Nacos 配置正文', undefined, undefined, '#'), workbenchHighlighting, workbenchEditorTheme, indentGuides(),
    language.current.of(languageExtensions()),
    readOnly.current.of(readonlyExtensions()),
    EditorView.updateListener.of(update => {if (hasUserTextChange(update)) current.current.onChange(update.state.doc.toString())})]}))
  // 格式化整篇替换放进单个事务并隔断历史：Ctrl+Z 一步回到格式化前，之前的输入历史不受影响。
  useImperativeHandle(ref,()=>({applyFormat(text:string){
    const instance=view.current
    if(!instance)return
    const current=instance.state.doc.toString()
    if(current===text)return
    instance.dispatch({changes:{from:0,to:current.length,insert:text},annotations:[isolateHistory.of('full')],scrollIntoView:true})
    instance.focus()
  },openSearch(replace=false){
    const instance=view.current
    if(!instance)return
    instance.focus()
    openEditorSearch(instance,replace)
  }}),[])
  useEffect(()=>{view.current?.dispatch({effects:readOnly.current.reconfigure(readonlyExtensions())})},[props.readOnly])
  useEffect(()=>{view.current?.dispatch({effects:search.current.reconfigure(editorSearchExtensions({replace:!props.readOnly}))})},[props.readOnly])
  useEffect(()=>{view.current?.dispatch({effects:language.current.reconfigure(languageExtensions())})},[props.type])
  useEffect(()=>{if(!props.focusRequest)return;const frame=requestAnimationFrame(()=>view.current?.focus());return()=>cancelAnimationFrame(frame)},[props.focusRequest])
  return <div ref={root} className="db-nacos-editor" />
})
type FormatIssue = TextDiffIssue & { code: string }
const noIssues: FormatIssue[] = []
export function ConfigDiff({ before, after, type = 'text', issues = noIssues, autoFocus = false, editable = false, onChange }: { before: string; after: string; type?: string; issues?: FormatIssue[]; autoFocus?: boolean; editable?: boolean; onChange?: (value: string) => void }) {
  return <TextDiff before={before} after={after} extensions={[configLanguage(type)]} extensionKey={type} issues={issues} note={nacosConfigValidationNote(type) || undefined} beforeLabel="变更前 / 历史版本" afterLabel="变更后 / 当前版本" autoFocus={autoFocus} editable={editable} onAfterChange={editable ? onChange : undefined} label="配置差异" />
}
