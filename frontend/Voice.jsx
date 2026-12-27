import React,{useEffect,useRef,useState} from 'react'
import {Mic,Square} from 'lucide-react'
import {Button} from './ui'
export default function Voice({setFile,onError,disabled}){
 const recording=useRef(),[active,set]=useState(false),alive=useRef(true)
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;recording.current?.stream.getTracks().forEach(t=>t.stop())}},[])
 async function toggle(){
 if(recording.current){if(recording.current.state==='recording')recording.current.stop();return}
 let stream
 try{
 const type=['audio/webm','audio/mp4','audio/ogg'].find(t=>MediaRecorder.isTypeSupported(t))
 if(!type)throw Error()
 stream=await navigator.mediaDevices.getUserMedia({audio:true})
 if(!alive.current||recording.current){stream.getTracks().forEach(t=>t.stop());return}
 const rec=new MediaRecorder(stream,{mimeType:type,audioBitsPerSecond:48000}),parts=[]
 rec.ondataavailable=e=>parts.push(e.data)
 rec.onerror=()=>onError("Recording failed.")
 rec.onstop=()=>{clearTimeout(timer);stream.getTracks().forEach(t=>t.stop());recording.current=null
 if(alive.current){set(false);const file=new File(parts,'Voice-'+Date.now()+'.'+type.slice(6),{type});if(file.size&&file.size<=33554432)setFile(file);else onError("Recording unavailable.")}}
 rec.start();recording.current=rec;set(true)
 const timer=setTimeout(()=>{if(rec.state==='recording')rec.stop()},120000)
 }catch{stream?.getTracks().forEach(t=>t.stop());onError("Microphone unavailable. Allow recording in your browser over HTTPS.")}
 }
 return <Button className="plain" disabled={disabled&&!active} aria-label={active?"Stop recording":"Record voice note"} onClick={toggle}>{active?<><Square size={16}/> Stop</>:<Mic size={18}/>}</Button>
}
