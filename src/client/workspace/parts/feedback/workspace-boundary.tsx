import React from 'react'
import {ResourceError} from './resource-error.tsx'

export class WorkspaceErrorBoundary extends React.Component<{children:React.ReactNode;resetKey?:string;onError?(error:Error):void},{error?:Error;key?:string}> {
  state: {error?:Error;key?:string} = {}
  componentDidCatch(error: Error): void { this.props.onError?.(error) }
  static getDerivedStateFromError(error: Error) { return {error} }
  static getDerivedStateFromProps(props: {resetKey?:string}, state: {error?:Error;key?:string}) {
    return props.resetKey !== state.key ? {error:undefined,key:props.resetKey} : null
  }
  render(): React.ReactNode {
    if (!this.state.error) return this.props.children
    return <ResourceError message={`数据库工作台渲染失败：${this.state.error.message}`} actions={<button className="db-text-button" type="button" onClick={() => this.setState({error:undefined})}>重试</button>} />
  }
}
