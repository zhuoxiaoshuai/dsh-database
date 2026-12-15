import React from 'react'
import {ResourceError} from './resource-error.tsx'
import {sourceUnavailableDiagnostic} from './boundary-diagnostic.ts'

/**
 * 数据源级边界：只包住单个页签的数据源内容。
 * 目的：一个 source 渲染崩了，左树、页签栏和其它页签照旧；诊断带 source 标识。
 */
export class SourceErrorBoundary extends React.Component<{children:React.ReactNode;sourceId:string;sourceName?:string;resetKey?:string;onError?(error:Error):void},{error?:Error;key?:string}> {
  state: {error?:Error;key?:string} = {}
  componentDidCatch(error: Error): void { this.props.onError?.(error) }
  static getDerivedStateFromError(error: Error) { return {error} }
  static getDerivedStateFromProps(props: {resetKey?:string}, state: {error?:Error;key?:string}) {
    return props.resetKey !== state.key ? {error:undefined,key:props.resetKey} : null
  }
  render(): React.ReactNode {
    if (!this.state.error) return this.props.children
    return <ResourceError copyLabel="复制诊断" message={sourceUnavailableDiagnostic(this.props.sourceId, this.props.sourceName, this.state.error.message)} actions={<button className="db-text-button" type="button" onClick={() => this.setState({error:undefined})}>重试</button>} />
  }
}
