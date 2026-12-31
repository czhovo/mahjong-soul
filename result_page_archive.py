"""Retain name-identified result pages as text records without saving PNG images."""
from pathlib import Path
from win_yaku import read_yaku
from result_page_vision import read_result_page
from player_nickname import Nickname
from frame_layout import calibrate
from screenshot_names import screenshot_time,result_filename
ROOT=Path(__file__).resolve().parent
WIN_RECORDS_FILE='win-settlement-records.txt'
MATCH_RECORDS_FILE='match-result-records.txt'


def _record_line(filename):
 return filename[:-4] if filename.endswith('.png') else filename


def _append_record(path,line):
 path.parent.mkdir(parents=True,exist_ok=True)
 with path.open('a',encoding='utf-8') as f:
  f.write(line+'\n')


class ResultPageArchive:
 def __init__(self,root=ROOT,players=4):
  self.players=players
  self.nickname=Nickname()
  self.root=Path(root);self.active=None;self.missing=0;self.other_win_streak=0
  self.pending_win=None
  self.last_match_seen=None
  self.match_finalized=False
 def begin_match(self):
  if self.nickname is not None:
   self.nickname.table_checked=False;self.nickname.candidates.clear()
  self.active=None;self.match_finalized=False;self.missing=0;self.other_win_streak=0
 def restore_match(self,page,captured_at):
  raw=page.get('record') or page.get('screenshot') or ''
  if page.get('kind')!='match-result' or not raw:return
  name=_record_line(Path(str(raw)).name)
  if '_终局_' not in name:return
  self.active=('match-result',name)
  prefix=name.split('_终局_',1)[0]
  self.stamp=prefix.split('_[',1)[0]
  self.last_match_seen=captured_at
  self.match_finalized=bool(page.get('archiveFinalized'))
  if self.match_finalized:self.final_page=dict(page)
 def finalize_match(self,native,captured_at=None,*,ranking_page=False):
  if self.match_finalized:return str(self.active[1])
  image,_=calibrate(native);page=read_result_page(image,players=self.players,nickname=self.nickname)
  if not page or page.get('kind')!='match-result':
   if not ranking_page:return None
   # The rank screen was positively identified on this very frame. Without
   # the local nickname, no score row can be attributed to this player.
   page={'kind':'match-result','complete':False,'rank':None,'points':None,'ptChange':None}
  account=self.nickname.text if self.nickname is not None else None
  if account:page={**page,'account':account}
  self.stamp=screenshot_time(captured_at)
  line=_record_line(result_filename(self.stamp,page,account=account))
  log_path=self.root/MATCH_RECORDS_FILE
  _append_record(log_path,line)
  self.active=('match-result',line)
  self.match_finalized=True
  self.final_page={**page,'screenshot':line,'record':line,'recordFile':str(log_path),'archiveFinalized':True}
  return line
 def flush_win(self):
  if self.pending_win is None:return None
  frame,page,stamp=self.pending_win
  if page['complete']:
   image,_=calibrate(frame)
   page={**page,'yakuSuffix':read_yaku(image,page)}
  account=self.nickname.text if self.nickname is not None else None
  if account:page={**page,'account':account}
  line=_record_line(result_filename(screenshot_time(stamp),page,account=account))
  log_path=self.root/WIN_RECORDS_FILE
  _append_record(log_path,line)
  self.pending_win=None
  self.other_win_streak=0
  return line

 def observe(self,native,observation,captured_at,*,confirm=None):
  image,_=calibrate(native)
  page=read_result_page(image,players=self.players,confirm=confirm,nickname=self.nickname,include_yaku=False)
  return self.observe_page(native,page,captured_at)

 def observe_page(self,native,page,captured_at):
  if not page:
   self.missing+=1;self.other_win_streak=0
   # One failed name match during an animation is not a page exit.
   saved=self.flush_win() if self.missing>=2 else None
   return {'kind':'saved-screenshot','screenshot':saved} if saved else None
  self.missing=0
  if page['kind']=='match-result':
   self.other_win_streak=0
   self.last_match_seen=captured_at
   result={**page,'archivePending':True}
   saved=self.flush_win()
   if saved:result['additional_screenshots']=[saved]
   return result
  if page['kind']=='other-win-settlement':
   # Require 2 consecutive other-win frames before flushing pending_win so a single
   # transient animation glitch never flushes an incomplete own-win record prematurely.
   self.other_win_streak+=1
   saved=self.flush_win() if self.other_win_streak>=2 else None
   if saved:return {**page,'additional_screenshots':[saved]}
   return page
  if page['kind']=='own-win-settlement' and not self.match_finalized:
   self.other_win_streak=0
   # Keep the last observed pixels even when the recognized fields are unchanged,
   # but never downgrade an already-complete pending_win with an incomplete frame.
   if self.pending_win is None or page.get('complete') or not self.pending_win[1].get('complete'):
    self.pending_win=(native.copy(),page,captured_at)
  return page
