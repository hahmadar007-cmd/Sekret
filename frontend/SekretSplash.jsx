import React, {useEffect, useRef, useState} from 'react';
import {mount, duration} from './scene.mjs';

// Mount once above the app. The app can load immediately underneath it.
export default function SekretSplash({onDone, skip=false, alwaysPlay=false, storageKey='sekret:splash:v1'}) {
  const host=useRef(null);
  const done=useRef(onDone);
  done.current=onDone;
  const [hidden,hide]=useState(false);
  useEffect(()=>{
    if(hidden) return;
    let frame, timer, stopped=false;
    const pref=window.matchMedia('(prefers-reduced-motion: reduce)');
    function finish(){
      if(stopped) return;
      stopped=true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if(!skip) try {localStorage.setItem(storageKey,'seen')} catch {}
      hide(true);
      done.current?.();
    }
    let seen=false;
    try {seen=localStorage.getItem(storageKey)==='seen'} catch {}
    if(skip || (seen && !alwaysPlay)){
      queueMicrotask(finish);
      return ()=>{stopped=true};
    }
    const stage=mount(host.current);
    let time=0;
    function resize(){stage.resize();stage.seek(time)}
    const observer=new ResizeObserver(resize);
    observer.observe(host.current);
    const start=performance.now();
    function draw(now){
      time=Math.min(duration,Math.max(0,(now-start)/1000));
      stage.seek(time);
      if(time>=duration) finish();
      else frame=requestAnimationFrame(draw);
    }
    function still(){
      if(!pref.matches)return;
      cancelAnimationFrame(frame);
      time=duration;
      stage.seek(time);
      timer=setTimeout(finish,600);
    }
    if(pref.matches)still();else draw(start);
    pref.addEventListener('change',still);
    return ()=>{stopped=true;observer.disconnect();pref.removeEventListener('change',still);clearTimeout(timer);cancelAnimationFrame(frame)};
  },[hidden,skip,alwaysPlay,storageKey]);
  if(hidden)return null;
  return <div className="splash" ref={host} style={{position:'fixed',inset:0,zIndex:10000,background:'#253D2C',overflow:'hidden'}}/>;
}
