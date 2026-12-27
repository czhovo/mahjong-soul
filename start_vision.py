from native_layout import crop_native,reference_pixels,pixel_box,layout_points,scale_of
"""Visible lobby button recognition, using calibrated client coordinates."""
import json
from pathlib import Path
import cv2
import numpy as np
from functools import lru_cache
from vision import load

ROOT=Path(__file__).parent/'templates/start'
REGIONS=json.loads((ROOT/'regions.json').read_text(encoding='utf-8'))
TEMPLATES={k:cv2.cvtColor(load(str(ROOT/(k+'.png'))),cv2.COLOR_BGR2GRAY) for k in REGIONS}
ROW_STEP=float(REGIONS['silver']['center'][1]-REGIONS['bronze']['center'][1])

@lru_cache(None)
def mode_label(name):
    path=ROOT/(name+'.png')
    if not path.exists():return None
    rgba=cv2.imread(str(path),cv2.IMREAD_UNCHANGED)
    if rgba is None:return None
    white=(rgba[:,:,:3].min(axis=2)>140).astype(np.uint8)*255
    if rgba.shape[2]==4:white[rgba[:,:,3]<128]=0
    nz=cv2.findNonZero(white)
    if nz is None:return None
    x,y,w,h=cv2.boundingRect(nz)
    return white[y:y+h,x:x+w]

def _match_mode_label(image,target_name,reject_names):
    ref_target=mode_label(target_name)
    if ref_target is None:return None
    x0,y0,x1,y1=pixel_box(image,(820,200,1200,720))
    area=image[y0:y1,x0:x1]
    if not area.size:return None
    sx,sy=scale_of(image)
    ink=((area.min(axis=2)>140)&(np.ptp(area.astype(np.int16),axis=2)<90)).astype(np.uint8)*255
    best_score=-1.0;best_center=None;candidate_box=None
    for scale in np.arange(.45,1.11,.025):
        t=cv2.resize(ref_target,None,fx=float(scale)*sx,fy=float(scale)*sy)
        if t.shape[0]>ink.shape[0] or t.shape[1]>ink.shape[1]:continue
        _,score,_,loc=cv2.minMaxLoc(cv2.matchTemplate(ink,t,cv2.TM_CCOEFF_NORMED))
        if score>best_score:
            best_score=float(score)
            best_center=layout_points([[x0+loc[0]+t.shape[1]/2,y0+loc[1]+t.shape[0]/2]],image)[0].tolist()
            candidate_box=(*loc,t.shape[1],t.shape[0])
    if candidate_box is None or best_score<.88:return None
    x,y,w,h=candidate_box
    px,py=max(1,round(8*sx)),max(1,round(8*sy))
    local_ink=ink[max(0,y-py):y+h+py,max(0,x-px):x+w+px]
    max_reject=-1.0
    for name in reject_names:
        ref=mode_label(name)
        if ref is None:continue
        for scale in np.arange(.45,1.11,.025):
            t=cv2.resize(ref,None,fx=float(scale)*sx,fy=float(scale)*sy)
            if t.shape[0]>local_ink.shape[0] or t.shape[1]>local_ink.shape[1]:continue
            _,score,_,_=cv2.minMaxLoc(cv2.matchTemplate(local_ink,t,cv2.TM_CCOEFF_NORMED))
            if score>max_reject:max_reject=float(score)
    return {'center':best_center,'score':best_score} if best_score>max_reject+.015 else None

def sanma_east(image):
    # Find the actual label in the right mode panel, rather than reuse the
    # four-player button coordinate. A four-player label must not win.
    return _match_mode_label(image,'w_sanrendong',('w_sirendong',))

def _has_mode_button_ink(image,center):
    cx,cy=center
    box=(max(820,cx-100),max(200,cy-30),min(1200,cx+100),min(760,cy+28))
    if box[2]<=box[0] or box[3]<=box[1]:return False
    area=crop_native(image,box)
    if not area.size:return False
    ink=((area.min(axis=2)>140)&(np.ptp(area.astype(np.int16),axis=2)<90))
    return float(ink.mean())>=.012

def _resolve_mode_row_step(east_center,sanma_center):
    if east_center is not None and sanma_center is not None:
        step=(sanma_center[1]-east_center[1])/2.0
        if 85.0<=step<=145.0:
            return float(step)
    return ROW_STEP

def recognize_start(image,sanma=False,*,lobby_only=False):
    scores={}
    for key,region in REGIONS.items():
        if lobby_only and key!='rank':continue
        x0,y0,x1,y1=region['box']
        area=cv2.cvtColor(crop_native(image,(x0-4,y0-4,x1+4,y1+4)),cv2.COLOR_BGR2GRAY)
        ref=reference_pixels(TEMPLATES[key],crop_native(image,(x0,y0,x1,y1)).shape[:2])
        scores[key]=float(cv2.minMaxLoc(cv2.matchTemplate(area,ref,cv2.TM_CCOEFF_NORMED))[1])
    controls={}
    page=None
    if scores['rank']>=.88:
        page='lobby';controls={'RANK':{'center':REGIONS['rank']['center'][:]}}
    elif lobby_only:pass
    elif scores['bronze']>=.88 and scores['silver']>=.88:
        page='rooms';controls={k.upper():{'center':REGIONS[k]['center'][:]} for k in ('bronze','silver')}
        if scores.get('gold',0)>=.88:
            controls['GOLD']={'center':REGIONS['gold']['center'][:]}
            # The fourth room is partly clipped by the list viewport. Its
            # visible upper section is clickable at the next fixed row.
            controls['JADE']={'center':[REGIONS['gold']['center'][0],REGIONS['gold']['center'][1]+ROW_STEP]}
    elif sanma:
        target=sanma_east(image)
        if target:
            page='modes';controls={'EAST':target}
            south=_match_mode_label(image,'w_sanrennan',('w_sanrendong','w_sirendong','w_sirennan'))
            if south is None:
                east_ref=REGIONS['east']['center'] if scores.get('east',0)>=.88 else None
                step=_resolve_mode_row_step(east_ref,target['center'])
                candidate=[float(target['center'][0]),min(735.0,float(target['center'][1]+step))]
                if _has_mode_button_ink(image,candidate):
                    south={'center':candidate,'score':target['score']}
            if south is not None:
                controls['SOUTH']=south
    elif scores['east']>=.88:
        page='modes'
        east_center=REGIONS['east']['center'][:]
        controls={'EAST':{'center':east_center}}
        south=_match_mode_label(image,'w_sirennan',('w_sirendong','w_sanrendong','w_sanrennan'))
        if south is None:
            sanma_ref=sanma_east(image)
            step=_resolve_mode_row_step(east_center,sanma_ref['center'] if sanma_ref else None)
            candidate=[float(east_center[0]),float(east_center[1]+step)]
            if _has_mode_button_ink(image,candidate):
                south={'center':candidate,'score':scores['east']}
        if south is not None:
            controls['SOUTH']=south
    return {'page':page,'controls':controls,'scores':scores}
