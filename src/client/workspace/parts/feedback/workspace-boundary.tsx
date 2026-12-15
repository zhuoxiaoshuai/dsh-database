import React from 'react'
import {ResourceError} from './resource-error.tsx'
import {boundaryDiagnostic} from './boundary-diagnostic.ts'

export class WorkspaceErrorBoundary extends React.Component<{children:React.ReactNode;resetKey?:string;paneId?:string;onError?(error:Error):void},{error?:Error;key?:string}> {
  state: {error?:Error;key?:string} = {}
  componentDidCatch(error: Error): void { this.props.onError?.(error) }
  static getDerivedStateFromError(error: Error) { return {error} }
  static getDerivedStateFromProps(props: {resetKey?:string}, state: {error?:Error;key?:string}) {
    return props.resetKey !== state.key ? {error:undefined,key:props.resetKey} : null
  }
  render(): React.ReactNode {
    if (!this.state.error) return this.props.children
    // 诊断只带 paneId 与首行前 64 字：error.message 可能整段带 SQL 正文，不能原样贴出来。
    return <ResourceError copyLabel="复制诊断" message={boundaryDiagnostic(this.props.paneId, this.state.error.message)} actions={<button className="db-text-button" type="button" onClick={() => this.setState({error:undefined})}>重试</button>} />
  }
}
