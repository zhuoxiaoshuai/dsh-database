export function downloadBlob(content:BlobPart,filename:string,type='text/plain;charset=utf-8',revokeDelayMs=0):void{
  const url=URL.createObjectURL(new Blob([content],{type}))
  const link=document.createElement('a');link.href=url;link.download=filename;link.click()
  if(revokeDelayMs>0)setTimeout(()=>URL.revokeObjectURL(url),revokeDelayMs)
  else URL.revokeObjectURL(url)
}
