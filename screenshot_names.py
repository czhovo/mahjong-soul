"""Windows-safe screenshot filenames with explicit China local time."""
from datetime import datetime,timezone,timedelta
import re

def screenshot_time(captured_at):
 t=datetime.fromtimestamp(captured_at/1000,timezone(timedelta(hours=8))) if isinstance(captured_at,(int,float)) else datetime.now(timezone(timedelta(hours=8)))
 return t.strftime('%Y-%m-%d_%H-%M-%S-')+f'{t.microsecond//1000:03d}'

def safe_name(text):return re.sub(r'[<>:"/\\|?*\x00-\x1f]','_',str(text))[:120]

def safe_account_tag(account):
 if not account:return ''
 cleaned=re.sub(r'[\s\x00-\x1f<>:"/\\|?*\[\]_]+','',str(account)).strip()[:32]
 return f'_[{cleaned}]' if cleaned else ''

def rebuild_filename(stamp,account=None):
 return f"{stamp}{safe_account_tag(account)}_局面重建.png"

def result_filename(stamp,page,account=None):
 tag=safe_account_tag(account if account is not None else page.get('account'))
 prefix=f"{stamp}{tag}"
 if page['kind']=='own-win-settlement':
  suffix=page.get('yakuSuffix') or ''
  if page.get('yakuman'):
   label=('役满','两倍役满','三倍役满','四倍役满','五倍役满','六倍役满')[page['yakuman']-1]
   if suffix:return f"{prefix}_{page['points'] if page.get('points') is not None else '未识别'}点_{label}_{suffix}.png"
   return f"{prefix}_{label}{page['points'] if page.get('points') is not None else '未识别'}点.png"
  fields=[str(page.get(k)) if page.get(k) is not None else '未识别' for k in ('han','fu','points')]
  return f"{prefix}_{fields[0]}番{fields[1]}符{fields[2]}点"+('_'+suffix if suffix else '')+'.png'
 rank=page.get('rank');points=page.get('points');pt=page.get('ptChange')
 return f"{prefix}_终局_第{rank if rank is not None else '未识别'}名_{points if points is not None else '未识别'}点_PT{format(pt,'+d') if isinstance(pt,int) else '未识别'}.png"
