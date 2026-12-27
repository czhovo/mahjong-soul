from native_layout import scale_of,crop_native
"""Visible round and wall counter OCR; null means unrecognized."""
from pathlib import Path
from functools import lru_cache
import cv2
import numpy as np
from vision import load
from score_vision import normalized,mask as gold
from settlement_vision import templates as white_templates,white,normalize
from start_vision import mode_label

ROOT=Path(__file__).parent
_ROOM_MODES={
    'w_sirendong':{'label':'四人东','players':4,'scheduled_winds':1},
    'w_sirennan':{'label':'四人南','players':4,'scheduled_winds':2},
    'w_sanrendong':{'label':'三人东','players':3,'scheduled_winds':1},
    'w_sanrennan':{'label':'三人南','players':3,'scheduled_winds':2},
}

@lru_cache(maxsize=1)
def _room_mode_templates():
    out={}
    for name in _ROOM_MODES:
        ref=mode_label(name)
        if ref is None:continue
        out[name]=[cv2.resize(ref,None,fx=sc*1.5,fy=sc*1.5,interpolation=cv2.INTER_AREA) for sc in (.25,.26,.27,.28,.29)]
    return out

def read_room_mode(image):
    """Read top-left table room banner (四人东/四人南/三人东/三人南) in resolution-independent ROI."""
    tpls=_room_mode_templates()
    if not tpls:return {'verified':False}
    raw=crop_native(image,(15,160,235,212))
    if not raw.size:return {'verified':False}
    crop=cv2.resize(raw,(330,78),interpolation=cv2.INTER_AREA)
    hsv=cv2.cvtColor(crop,cv2.COLOR_BGR2HSV)
    ink=((hsv[:,:,0]>=10)&(hsv[:,:,0]<=38)&(hsv[:,:,1]>=60)&(hsv[:,:,2]>=110)).astype(np.uint8)*255
    if float(ink.mean())<.008:return {'verified':False}
    scores=[]
    for name,scaled in tpls.items():
        best=max((float(cv2.minMaxLoc(cv2.matchTemplate(ink,t,cv2.TM_CCOEFF_NORMED))[1]) for t in scaled),default=-1.0)
        scores.append((best,name))
    scores.sort(reverse=True)
    if len(scores)<2:return {'verified':False}
    best_score,best_name=scores[0]
    margin=best_score-scores[1][0]
    if best_score>=.72 and margin>=.05:
        meta=_ROOM_MODES[best_name]
        return {'verified':True,'code':best_name,'label':meta['label'],'players':meta['players'],
                'scheduled_winds':meta['scheduled_winds'],'score':round(best_score,4),'margin':round(margin,4)}
    return {'verified':False,'score':round(best_score,4),'margin':round(margin,4)}

def public_counters(image):
    sx,sy=scale_of(image);area_scale=sx*sy
    refs=white_templates('w');values={}
    for name,(x0,y0,x1,y1) in {'riichi_sticks':(79,124,117,158),'honba':(179,124,217,158)}.items():
        binary=white(crop_native(image,(x0,y0,x1,y1)));_,_,stats,_=cv2.connectedComponentsWithStats(binary)
        boxes=sorted(tuple(s[:4]) for s in stats[1:] if s[4]>8*area_scale and s[3]>=10*sy)
        digits=[]
        for x,y,w,h in boxes:
            sample=normalize(binary[y:y+h,x:x+w]);ranked=sorted((float(np.mean(abs(sample-ref))),digit) for digit,ref in refs.items())
            if ranked[0][0]>.22 or ranked[1][0]-ranked[0][0]<.03:break
            digits.append(ranked[0][1])
        values[name]=int(''.join(digits)) if len(digits)==len(boxes) and 1<=len(digits)<=2 else None
    return values

def read_seats(image):
    boxes={'self':(574,384,611,408),'right':(754,384,791,408),
           'opposite':(754,258,791,283),'left':(575,258,611,283)}
    counts={}
    for position,(x0,y0,x1,y1) in boxes.items():
        hsv=cv2.cvtColor(crop_native(image,(x0,y0,x1,y1)),cv2.COLOR_BGR2HSV)
        counts[position]=int(np.count_nonzero(((hsv[:,:,0]<10)|(hsv[:,:,0]>170))&(hsv[:,:,1]>140)&(hsv[:,:,2]>110)))
    candidates=[p for p,n in counts.items() if n>100*np.prod(scale_of(image))]
    if len(candidates)!=1:return {'verified':False,'counts':counts}
    order=['self','right','opposite','left'];dealer=order.index(candidates[0])
    return {'verified':True,'seats':{p:(i-dealer)%4 for i,p in enumerate(order)},'dealer':candidates[0]}

def read_turn(image):
    boxes={'self':(648,386,718,405),'opposite':(648,265,718,285),
           'left':(587,303,609,364),'right':(761,303,784,364)}
    counts={}
    for p,(x0,y0,x1,y1) in boxes.items():
        hsv=cv2.cvtColor(crop_native(image,(x0,y0,x1,y1)),cv2.COLOR_BGR2HSV)
        counts[p]=int(np.count_nonzero((hsv[:,:,0]>=18)&(hsv[:,:,0]<=42)&(hsv[:,:,1]>100)&(hsv[:,:,2]>180)))
    active=[p for p,n in counts.items() if n>70*np.prod(scale_of(image))]
    return {'position':active[0] if len(active)==1 else None,'counts':counts}

def cyan(image):
    hsv=cv2.cvtColor(image,cv2.COLOR_BGR2HSV)
    return cv2.inRange(hsv,np.array([65,35,100]),np.array([110,255,255]))

def read_number(crop,templates,min_margin=.015,variants=None,*,max_error=.34,scale=(1.0,1.0)):
    sx,sy=scale
    binary=cyan(crop)
    count,labels,stats,centroids=cv2.connectedComponentsWithStats(binary)
    boxes=sorted([tuple(s[:4]) for s in stats[1:] if s[4]>=5*sx*sy and s[3]>=6*sy])
    digits=[]
    for x,y,w,h in boxes:
        sample=normalized(binary[y:y+h,x:x+w])
        ranking=sorted((min(float(np.mean(abs(sample-t))),
                           *(float(np.mean(abs(sample-v))) for v in (variants or {}).get(n,[]))),n)
                       if (variants or {}).get(n) else (float(np.mean(abs(sample-t))),n)
                       for n,t in templates.items())
        digits.append({'digit':ranking[0][1],'error':ranking[0][0],'margin':ranking[1][0]-ranking[0][0]})
    accepted=1<=len(digits)<=2 and all(d['error']<max_error and d['margin']>min_margin for d in digits)
    return {'value':int(''.join(d['digit'] for d in digits)) if accepted else None,'digits':digits}

@lru_cache(maxsize=1)
def round_templates():
    atlas=load(str(ROOT/'static-assets/extracted/num_left.png'))
    templates={str(n):normalized(cyan(atlas[:,20*n:20*(n+1)])) for n in range(10)}
    # Actual rendered counter glyph, recorded from a visually verified 55.
    # Tested independently against the earlier 59 frame; never infer a value
    # from expected game progression when its pixels are ambiguous.
    def _opt_gray(rel):
        p=ROOT/rel
        return cv2.imread(str(p),cv2.IMREAD_GRAYSCALE) if p.is_file() else None
    fives=[_opt_gray(f'templates/digits/{name}') for name in ['visible-wall-digit-5.png','visible-wall-digit-5b.png']]
    variants={'5':[normalized(five) for five in fives if five is not None]}
    six=_opt_gray('templates/digits/visible-wall-digit-6.png')
    if six is not None:variants['6']=[normalized(six)]
    for name in ('visible-wall-digit-6-0.png','visible-wall-digit-6-1.png'):
        sample=_opt_gray(f'templates/digits/{name}')
        if sample is not None:variants.setdefault('6',[]).append(normalized(sample))
    eight=_opt_gray('templates/digits/visible-wall-digit-8.png')
    if eight is not None:variants['8']=[normalized(eight)]
    three=_opt_gray('templates/digits/visible-wall-digit-3.png')
    if three is not None:variants['3']=[normalized(three)]
    hand_templates={str(n):normalized(gold(load(str(ROOT/'static-assets/extracted'/f'{n}.png')))) for n in range(1,5)}
    wind_atlas=load(str(ROOT/'static-assets/extracted/chang.png'))
    winds=[normalized(cyan(wind_atlas[:,29*(n+1):29*(n+2)])) for n in range(4)]
    hand_variants={}
    four=_opt_gray('templates/digits/visible-hand-digit-4.png')
    if four is not None:hand_variants['4']=[normalized(four)]
    return templates,variants,hand_templates,winds,hand_variants

def read_round(image,*,include_seats=True):
    scale=scale_of(image)
    templates,variants,hand_templates,winds,hand_variants=round_templates()
    wind_sample=normalized(cyan(crop_native(image,(653,308,677,331))))
    wind_scores=[]
    if wind_sample is not None:
        for n in range(4):
            template=winds[n]
            wind_scores.append((float(np.mean(abs(wind_sample-template))),n))
    wind_scores.sort()
    wind=wind_scores[0][1] if wind_scores and wind_scores[0][0]<.22 and wind_scores[1][0]-wind_scores[0][0]>.06 else None
    return {'remaining':read_number(crop_native(image,(677,335,711,355)),templates,min_margin=.04,variants=variants,scale=scale),
            'hand_number':read_number(crop_native(image,(678,309,693,329)),hand_templates,variants=hand_variants,max_error=.4,scale=scale),
            'wind':wind,'wind_candidates':wind_scores,'counters':public_counters(image),'seat_identity':read_seats(image) if include_seats else {},'turn':read_turn(image),'verified':False}


class RoundSeatCache:
    """Monotonic round-to-seat cache immune to transient animation OCR glitches."""

    def __init__(self,*,min_rebind_frames=4,min_rebind_seconds=1.0):
        self.min_rebind_frames=min_rebind_frames
        self.min_rebind_seconds=min_rebind_seconds
        self.reset()

    def reset(self):
        self.seat_key=None
        self.seat_map=None
        self.rebind=None

    def resolve(self,key,valid_key,has_visible_hand,read_identity,*,now=None):
        from time import perf_counter
        sanma_mode=bool(key[0])
        players=3 if sanma_mode else 4
        same=(self.seat_key is not None
              and key[0]==self.seat_key[0]
              and any(v is not None for v in key[1:])
              and all(v is None or v==old for v,old in zip(key[1:],self.seat_key[1:])))
        if same:
            self.rebind=None
            return self.seat_map
        if not has_visible_hand():
            self.rebind=None
            return {'verified':False,'reason':'no-visible-hand'}
        identity=read_identity()
        if not identity.get('verified'):
            self.rebind=None
            return identity
        if self.seat_key is None:
            self.rebind=None
            if valid_key:
                self.seat_key,self.seat_map=key,identity
            return identity
        # All three round counters occluded (None, None, None) during an overlay
        # with unchanged visible dealer marker: keep verified seats without touching seat_key.
        if all(v is None for v in key[1:]) and identity.get('seats')==self.seat_map.get('seats'):
            self.rebind=None
            return identity
        if not valid_key:
            self.rebind=None
            return {
                'verified':False,
                'reason':'incomplete-round-transition',
                'previousRound':list(self.seat_key[1:]),
                'observedRound':list(key[1:]),
                'observedSeats':identity.get('seats'),
            }
        _,old_wind,old_hand,old_honba=self.seat_key
        repeat=(key[1]==old_wind and key[2]==old_hand and key[3]==old_honba+1
                and identity.get('seats')==self.seat_map.get('seats'))
        advanced=(key[1:3]==(old_wind+(old_hand==players),old_hand%players+1)
                  and key[3] in (0,old_honba+1))
        rotated=all(
            identity.get('seats',{}).get(p)==(3 if (sanma_mode and s==3) else (s-1)%players)
            for p,s in self.seat_map.get('seats',{}).items()
        )
        if repeat or (advanced and rotated):
            self.rebind=None
            self.seat_key,self.seat_map=key,identity
            return identity
        ts=perf_counter() if now is None else now
        sig=(key,tuple(sorted((identity.get('seats') or {}).items())))
        if self.rebind is None or self.rebind['sig']!=sig:
            self.rebind={'sig':sig,'frames':1,'since':ts}
        else:
            self.rebind['frames']+=1
        if self.rebind['frames']>=self.min_rebind_frames and (ts-self.rebind['since'])>=self.min_rebind_seconds:
            self.rebind=None
            self.seat_key,self.seat_map=key,identity
            return identity
        reason='dealer-not-rotated' if (advanced and not rotated) else 'unconfirmed-round-jump'
        return {
            'verified':False,
            'reason':reason,
            'previousRound':list(self.seat_key[1:]),
            'observedRound':list(key[1:]),
            'observedSeats':identity.get('seats'),
        }
