from native_layout import scale_of,crop_native
"""Name-bound own win/result pages; no concealed information or OCR guesses."""
from pathlib import Path
from functools import lru_cache
import cv2
import numpy as np
from settlement_vision import white,normalize,templates
from phase_vision import confirm_error,BUTTON_ERROR
from win_value_vision import read_win_values
from win_yaku import read_yaku
from player_nickname import WIN
ROOT=Path(__file__).resolve().parent

def name_match(image,box,kind,nickname):
 if nickname is None:return 0.
 return nickname.score(image,box,kind)

@lru_cache(None)
def pt_templates():
 result={}
 for digit in range(10):
  im=cv2.imread(str(ROOT/'static-assets/extracted/settlement'/f'h_{digit}.png'),cv2.IMREAD_UNCHANGED)
  result[str(digit)]=normalize((im[:,:,3]>128).astype(np.uint8)*255)
 return result

def number_value(digits,negative=False,colored=False):
 # PT glyphs can narrowly exceed the normal error limit after scaling.
 # Accept that narrow band only when the runner-up is clearly worse.
 def accepted(d):
  return (d['error']<.27 and d['margin']>.015 or
          colored and d['error']<.28 and d['margin']>.05)
 if not digits or not all(accepted(d) for d in digits):return None
 return int(''.join(d['digit'] for d in digits))*(-1 if negative else 1)

def number(image,box,colored=False):
 sx,sy=scale_of(image);area_scale=sx*sy
 x0,y0,x1,y1=box;im=crop_native(image,(x0,y0,x1,y1))
 if colored:
  b,g,r=[im[:,:,i].astype(float) for i in range(3)]
  binary=(((g>100)&(g>r*1.18)&(g>b*1.02))|((r>140)&(r>g*1.4)&(r>b*1.3))).astype(np.uint8)*255
 else:binary=white(im)
 _,_,stats,_=cv2.connectedComponentsWithStats(binary)
 boxes=sorted(tuple(s[:4]) for s in stats[1:] if s[4]>=8*area_scale and s[3]>=9*sy)
 neg=bool(boxes and any(s[4]>=5*area_scale and s[3]<=6*sy and s[2]>=5*sx and s[0]+s[2]<=boxes[0][0] for s in stats[1:]))
 if not colored:
  # A leading minus scales with the score digits; at 1080p it can
  # exceed the old six-pixel limit and enter the digit candidates.
  components=sorted(tuple(s[:4]) for s in stats[1:] if s[4]>=5*area_scale)
  neg=False
  if len(components)>=2:
   x,y,w,h=components[0]
   if boxes and boxes[0]==(x,y,w,h) and w>=2*h:boxes=boxes[1:]
   if boxes:
    dx,dy,dw,dh=boxes[0]
    neg=w>=2*h and h<=dh*.35 and 0<=dx-x-w<=dh*.65 and dy+.2*dh<=y+h/2<=dy+.8*dh
 # Ignore the plus sign; a short isolated horizontal stroke is the minus.
 # A leading 4 also has full horizontal/vertical strokes. A negative value
 # cannot start with a plus, and a plus must cross near its centre.
 if colored and boxes and not neg:
  x,y,w,h=boxes[0];p=binary[y:y+h,x:x+w]
  rows=(p>0).mean(axis=1);columns=(p>0).mean(axis=0)
  if (.5<w/h<1.4 and rows.max()>.95 and columns.max()>.95
      and .3<=rows.argmax()/h<=.6 and .3<=columns.argmax()/w<=.7):boxes=boxes[1:]
 refs=templates('ww');digits=[]
 for x,y,w,h in boxes:
  v=normalize(binary[y:y+h,x:x+w]);scores=sorted((min(float(np.mean(abs(v-t))),float(np.mean(abs(v-pt_templates()[n])))) if colored else float(np.mean(abs(v-t))),n) for n,t in refs.items())
  digits.append({'digit':scores[0][1],'error':scores[0][0],'margin':scores[1][0]-scores[0][0]})
 return {'value':number_value(digits,neg,colored),'digits':digits}

# Coordinates normalized to the established 1368x800 window geometry.
def pt_box(left,top,right,bottom):
 # Keep the final digit of a signed three-digit PT value inside every row.
 return left,top,right+8,bottom

ROWS=[((680,165,920,210),(703,211,885,275),pt_box(1077,225,1140,264)),
      ((750,323,950,365),(773,365,918,417),pt_box(1070,373,1125,409)),
      ((825,453,1030,495),(837,495,988,555),pt_box(1133,505,1194,541)),
      ((890,583,1100,628),(889,624,1060,685),pt_box(1195,633,1255,673))]

def read_rank_result(image,players,nickname=None):
 rows=ROWS[:players]
 names=[name_match(image,n,'rank',nickname) for n,_,_ in rows]
 hits=[i for i,v in enumerate(names) if v>=.75]
 if len(hits)!=1 or (nickname is not None and names[hits[0]]-max((v for j,v in enumerate(names) if j!=hits[0]),default=0)<.08):
  # OCR fallback when pixel template matching is borderline (e.g. table-only small template).
  if nickname is not None and getattr(nickname,'text',None):
   ocr_scores=[nickname.match_text(image,n,'rank',pixel_score=names[idx]) for idx,(n,_,_) in enumerate(rows)]
   ocr_hits=[i for i,v in enumerate(ocr_scores) if v>=.8]
   if len(ocr_hits)==1:
    hits=ocr_hits
    names=[max(a,b) for a,b in zip(names,ocr_scores)]
   else:
    return None
  else:
   return None
 i=hits[0];score=number(image,rows[i][1]);pt=number(image,rows[i][2],True)
 return {'kind':'match-result','nameScore':names[i],'rank':i+1,'points':score['value'],'ptChange':pt['value'],'complete':score['value'] is not None and pt['value'] is not None,'evidence':{'points':score,'pt':pt}}

def ranking_scores_visible(image,players):
 # Multiple independent score rows identify the page, never the user's rank.
 hits=0
 for _,box,_ in ROWS[:players]:
  value=number(image,box)['value']
  if value is not None and value%100==0:
   hits+=1
   if hits==2:return True
 return False

WIN_BADGE=(1250,100,1367,215)
WIN_BADGE_SCORE=.72
WIN_BADGE_MARGIN=.20

@lru_cache(1)
def _win_badge_templates():
 result={}
 for kind,filename in (('ron','pg_he.png'),('tsumo','pg_zimo.png')):
  im=cv2.imread(str(ROOT/'static-assets/extracted/controls'/filename),cv2.IMREAD_UNCHANGED)
  if im is None or im.ndim!=3 or im.shape[2]<4:continue
  bgr=im[:,:,:3]
  mask=(im[:,:,3]>128).astype(np.uint8)*255
  variants=[]
  for s in (.68,.71):
   tw,th=max(8,int(round(bgr.shape[1]*s))),max(8,int(round(bgr.shape[0]*s)))
   variants.append((
    cv2.resize(bgr,(tw,th),interpolation=cv2.INTER_AREA),
    cv2.resize(mask,(tw,th),interpolation=cv2.INTER_NEAREST),
   ))
  result[kind]=variants
 return result

def read_win_badge(image):
 """Detect the top-right 和 / 自摸 sakura badge on a win settlement screen."""
 tpls=_win_badge_templates()
 if len(tpls)<2:return None,0.0
 roi=crop_native(image,WIN_BADGE)
 if not roi.size:return None,0.0
 rw,rh=WIN_BADGE[2]-WIN_BADGE[0],WIN_BADGE[3]-WIN_BADGE[1]
 canon=cv2.resize(roi,(rw,rh),interpolation=cv2.INTER_AREA)
 scores={}
 for kind,variants in tpls.items():
  best=-1.0
  for tb,tm in variants:
   res=cv2.matchTemplate(canon,tb,cv2.TM_CCOEFF_NORMED,mask=tm)
   _,mx,_,_=cv2.minMaxLoc(res)
   if np.isfinite(mx) and mx>best:best=float(mx)
  scores[kind]=best
 ranked=sorted(scores.items(),key=lambda kv:kv[1],reverse=True)
 best_kind,best_score=ranked[0]
 second_score=ranked[1][1]
 if best_score>=WIN_BADGE_SCORE and best_score-second_score>=WIN_BADGE_MARGIN:
  return best_kind,round(best_score,4)
 return None,0.0

def read_result_page(image,players=4,*,confirm=None,nickname=None,include_yaku=True):
 if (confirm_error(image) if confirm is None else confirm)<BUTTON_ERROR:
  page=read_rank_result(image,players,nickname)
  if page:return page
 confidence=name_match(image,WIN,'win',nickname)
 if confidence>=.8:
  totals=read_win_values(image,players=players)
  # The score appears after the han/fu badge. Leave the worker free to
  # capture that later frame before paying the cost of yaku OCR.
  suffix=read_yaku(image,totals) if include_yaku and totals['complete'] else ''
  return {'kind':'own-win-settlement','nameScore':confidence,**totals,'yakuSuffix':suffix}
 win_type,badge_score=read_win_badge(image)
 if win_type:
  # Only invoke OCR fallback once a win settlement badge is positively detected
  # (zero overhead on normal in-game frames).
  diag={}
  if nickname is not None and getattr(nickname,'text',None):
   text_conf=nickname.match_text(image,WIN,'win',pixel_score=confidence)
   if text_conf>=.8:
    totals=read_win_values(image,players=players)
    suffix=read_yaku(image,totals) if include_yaku and totals['complete'] else ''
    return {'kind':'own-win-settlement','nameScore':round(max(confidence,text_conf),4),'nameMatchSource':'ocr-fallback',**totals,'yakuSuffix':suffix}
   last_txt,last_sc=getattr(nickname,'last_ocr_match',(None,0.0))
   diag={'nameScore':round(float(confidence),4),'winOcrText':last_txt,'winOcrScore':round(float(last_sc),4)}
  return {'kind':'other-win-settlement','winType':win_type,'badgeScore':badge_score,**diag}
 return None
