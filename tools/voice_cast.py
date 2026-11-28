#!/usr/bin/env python3
"""voice_cast.py - give every character in the game his own voice. The narrator stays Kokoro (voice_build.py).

    python E:\\VN-Tools\\asset-toolkit\\gpu_job.py -- E:\\VN-Tools\\qwen3-tts\\.venv\\Scripts\\python.exe ^
        tools\\voice_cast.py design|clone [--who a,b] [--limit N]
    (run it with GPU_EITHER=1 so it takes whichever card is free; LOCAL_AI.md rule 10)

design: Qwen3-TTS 1.7B VoiceDesign (Apache-2.0) speaks one reference line per character from a written description
        of the man (CAST below) -> tools/voice_cast/<who>.wav, and a cast reel to listen to, cast_reel.wav.
clone:  Qwen3-TTS 1.7B Base (Apache-2.0) clones each reference for every line that character speaks in
        tools/voice_lines.json -> assets/voice/<fnv1a of the text>.ogg, replacing the Kokoro stand-in. Designing
        once and cloning keeps a voice the same from line to line; VoiceDesign alone re-invents it every call.
Resumable: tools/voice_cast/done.json maps each file to who spoke it and the text it was made from.
Then run tools/voice_check.py (Whisper) on the result. 2026-11-25.
"""
import json, os, subprocess, sys, tempfile, time
import numpy as np
import soundfile as sf
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from voice_build import fnv1a, say_form, junk, OUT, OPUS  # noqa: E402

CAST_DIR = os.path.join(HERE, 'voice_cast')
DESIGN = r'F:\AI\tts\Qwen3-TTS-12Hz-1.7B-VoiceDesign'
BASE = r'F:\AI\tts\Qwen3-TTS-12Hz-1.7B-Base'
ENG = 'an English accent of the early 1600s, not American'
# Who each man is, as far as the record lets us say, and how he should sound. All speak English English.
CAST = {
    'wingfield': f"An English gentleman in his late fifties, President of a colonial council: stiff, formal and proud, "
                 f"measured and a little pompous, a dry upper-class voice, {ENG}.",
    'kendall': f"An English soldier in his thirties, a captain: clipped, hard and gruff, short sentences, a low firm "
               f"voice used to giving orders, {ENG}.",
    'gosnold': f"An English sea captain of about thirty-five: warm, steady authority, confident and plain-spoken, a "
               f"clear medium voice, {ENG}.",
    'smith': f"A young English soldier of twenty-seven from Lincolnshire: brash, quick and sure of himself, "
             f"energetic, a little impatient, a medium-high voice with a country edge, {ENG}.",
    'hunt': f"An English clergyman in his late thirties: gentle, calm and warm, a soft and patient preacher's voice, "
            f"{ENG}.",
    'laydon': f"A young English labourer in his twenties from the country: plain, honest and tired, a rough rural "
              f"accent, a medium voice, {ENG}.",
    'laxon': f"An English carpenter in his thirties: practical, steady and dry-humoured, a Midlands working man's "
             f"voice, medium-low, {ENG}.",
    'newport': f"An English sea captain in his late forties, master of a fleet: commanding and booming, a deep "
               f"weathered voice that carries across a deck, {ENG}.",
    'percy': f"A young English aristocrat of twenty-six, a nobleman's son: refined, soft-spoken and precise, a light "
             f"cultured voice, {ENG}.",
    'archer': f"An English gentleman of about thirty, trained in the law: articulate, sharp and quick, a crisp "
              f"medium voice, {ENG}.",
    'clerk': f"An English company clerk in his forties: precise, dry and a little nasal, careful with every word, "
             f"{ENG}.",
    'sailor': f"An old English seaman in his fifties from the West Country: gravelly, weathered and rough, slow and "
              f"knowing, a West Country burr, {ENG}.",
    'gent': f"A young English gentleman in his twenties seeking his fortune: eager, posh and a little arrogant, a "
            f"bright upper-class voice, {ENG}.",
    'cook': f"An English ship's cook in his forties: hoarse and grumbling, a rough working voice, {ENG}.",
    'boy': f"An English ship's boy of about twelve: a young boy's high clear voice, quick and cheeky, {ENG}.",
    'snore': f"A sleepy English sailor woken from sleep: mumbling, slow and drowsy, low and rough, {ENG}.",
    'sick': f"A seasick young English gentleman: weak, queasy and miserable, posh but faint, {ENG}.",
    'cooper': f"An English cooper in his fifties who mends barrels: grumpy, gruff and impatient, a rough craftsman's "
              f"voice, {ENG}.",
    'irons': f"An English prisoner held in chains below decks: hoarse, low, desperate and bitter, {ENG}.",
    'helmsman': f"A middle-aged English seaman at the helm: steady, terse and calm, a plain working voice, {ENG}.",
    # Chapter IV. Their ages are not recorded; these are only what their parts call for.
    'studley': f"An English merchant clerk keeping a colony's store: careful, anxious and tired, counting every "
               f"measure, a quiet precise middle voice, {ENG}.",
    'ratcliffe': f"An English sea captain of the council, sick and resentful: bitter, aggrieved and blustering, "
                 f"a harsh middle-aged voice, {ENG}.",
    'martin': f"An English gentleman of the council, a father whose son is sick: grieving and angry, a strained "
              f"older voice, {ENG}.",
    # Chapter V
    'read': f"An English blacksmith condemned to hang: rough, frightened and sullen, a hoarse working man's "
            f"voice, {ENG}.",
    'bargeman': f"An English soldier in a cold boat on a winter river: tired, restless and grumbling, a plain "
                f"working voice, {ENG}.",
    # Chapter VI. Their ages are not recorded either; these are what their parts call for.
    'scrivener': f"A young English gentleman of the council in his twenties: earnest, capable and a little "
                 f"harried, a clear educated voice, {ENG}.",
    'todkill': f"An English soldier and servant in his twenties who writes things down: plain, observant and "
               f"loyal, a steady working man's voice with a dry edge, {ENG}.",
    'russell': f"An English doctor of physic in his forties: calm, learned and wry, a measured, reassuring "
               f"voice, {ENG}.",
    # Chapter VII
    'spelman': f"An English boy of about fourteen, a gentleman's son, starving and wary: quick, young and "
               f"thin-voiced, a little frightened, {ENG}.",
    'davis': f"An English soldier captain in his thirties holding a small fort: blunt, defensive and wary, "
             f"a hard plain voice, {ENG}.",
    'strachey': f"An English gentleman writer and secretary in his late thirties: observant, articulate and "
                f"grave, a cultivated measured voice, {ENG}.",
    'gates': f"An English soldier knight in his fifties, a governor: grave, firm and commanding, a deep "
             f"steady voice, {ENG}.",
    'digger': "A modern American archaeologist in his thirties: careful, warm and plain-spoken, a clear "
              "friendly voice, a present-day American accent.",
    # Chapter VIII. Ages from the record where known; otherwise what the part calls for.
    'delawarr': f"An English lord and governor in his thirties, newly arrived and soon sick: aristocratic, stern and "
                f"formal, a commanding but tired voice, {ENG}.",
    'hamor': f"An English colonial secretary in his twenties, an eager pamphleteer: smooth, confident and "
             f"persuasive, a bright educated voice, {ENG}.",
    'dale': f"An English soldier and marshal in his forties, a hard disciplinarian: clipped, severe and "
            f"certain, a harsh low voice, {ENG}.",
    'rolfe': f"A young English gentleman planter in his late twenties, earnest and devout: careful, sincere "
             f"and a little anxious, a soft clear voice, {ENG}.",
    'argall': f"An English sea captain in his thirties, practical and calculating: blunt, quick and cool, "
              f"a firm seaman's voice, {ENG}.",
    # Chapter IX, 27 Nov
    'yeardley': f"An English soldier and new governor in his early thirties, newly knighted: measured, formal "
                f"and careful to sound lawful, a steady middle voice, {ENG}.",
    'pory': f"An English scholar and secretary in his fifties, a well-travelled talker: dry, witty and "
            f"precise, a mellow educated voice, {ENG}.",
    'persey': f"An English merchant in his thirties who keeps the Company's store: guarded, businesslike "
              f"and a little defensive, a plain clipped voice, {ENG}.",
    'spence': f"An English farmer and old soldier in his forties, one of the first settlers: weathered, "
              f"plain-spoken and slow, a rough country voice, {ENG}.",
    # Chapter X, 27 Nov. Ages are not recorded for Pace, Nuce or Frethorne; these are what their parts call for.
    'wyatt': f"An English gentleman and new governor in his early thirties, of an old knightly family: courteous, "
             f"composed and official, a smooth educated voice, {ENG}.",
    'pace': f"An English planter in his thirties, woken in the night with terrible news: urgent, low and steady, "
            f"a plain working man's voice, {ENG}.",
    'nuce': f"An English captain in his forties commanding a small settlement, kind and worn out: fatherly, "
            f"practical and tired, a warm low voice, {ENG}.",
    'gsandys': f"An English gentleman and poet in his forties, the colony's treasurer: cool, cultivated and "
               f"precise, a dry measured voice, {ENG}.",
    'frethorne': f"A young English servant boy in his teens, starving and homesick, begging his parents for "
                 f"help: thin, pleading and earnest, a young country voice, {ENG}.",
    # Chapter XI, 27 Nov. Plymouth. Bradford was born 1590 and Winslow 1595; the others' ages are what the parts call for.
    'bradford': f"An English yeoman's son of about thirty, recovering from sickness, soon the colony's governor: grave, "
                f"plain-spoken and devout, a steady country voice, {ENG}.",
    'winslow': f"A young English gentleman in his mid twenties, educated and ambitious: quick, articulate and "
               f"persuasive, a bright clear voice, {ENG}.",
    'cushman': f"An English tradesman and church agent in his forties, defending a hard bargain he made: earnest, "
               f"weary and a little defensive, a plain worn voice, {ENG}.",
    'weston': f"An English London merchant, impatient with people who will not sign his terms: brisk, sharp "
              f"and businesslike, a clipped city voice, {ENG}.",
    'carver': f"An English merchant and church agent in his forties, caught between two quarrelling sides: mild, "
              f"careful and courteous, a soft older voice, {ENG}.",
    # Chapter XII, 27 Nov. Massachusetts Bay. Winthrop was born 1588 and Dudley 1576; the others' ages are what the parts call for.
    'winthrop': f"An English gentleman lawyer in his forties, governor of a new colony: grave, measured and "
                f"self-assured, a cultivated low voice used to presiding, {ENG}.",
    'dudley': f"An English gentleman in his mid fifties, the colony's deputy governor, writing home plainly: blunt, "
              f"stern and weathered, a gruff older voice, {ENG}.",
    'williams': f"A young English minister of about thirty, earnest and unbending in argument: passionate, quick "
                f"and sincere, a clear tenor voice, {ENG}.",
    'endecott': f"An English soldier-magistrate in his late forties, reading out his orders: hard, curt and "
                f"impatient, a rough commanding voice, {ENG}.",
    'gardener': f"An English military engineer in his late thirties commanding a small river fort, warning men who "
                f"will not listen: dry, sardonic and plain-spoken, a worn practical voice, {ENG}.",
    'mason': f"An English captain in his late thirties, a hard professional soldier: terse, flat and matter-of-fact, "
             f"a low steady voice, {ENG}.",
    'underhill': f"An English captain in his thirties, a soldier who also writes for the press: brisk, assured and "
                 f"a little showy, a bright carrying voice, {ENG}.",
    'hutchinson': f"An English woman in her mid forties, with a teacher's calm confidence, questioned by "
                  f"a court of men: composed, sharp and unafraid, a clear mature female voice, {ENG}.",
    # Chapter XIII: the Dutch speaker gets a Dutch accent, Pastorius a German one, not {ENG}
    'devries': "A Dutch sea captain and landowner in his fifties, warning a governor who will not listen: blunt, "
               "weathered and indignant, a strong low voice, a Dutch accent of the 1600s.",
    'hart': f"An English town clerk in his thirties on Long Island, reading out his town's letter: plain, steady and "
            f"quietly firm, a clear medium voice, {ENG}.",
    'penn': f"An English Quaker gentleman of about forty, proprietor of a colony: earnest, warm and persuasive, a "
            f"cultured medium voice, {ENG}.",
    'pastorius': "A German scholar and Quaker in his late thirties, a village clerk and schoolmaster: careful, grave "
                 "and gentle, a thoughtful medium voice, a German accent of the 1600s.",
    # Chapter XIV: Boltzius, the German pastor at Ebenezer, gets a German accent, not {ENG}
    'mdclerk': f"An English clerk of a small colonial assembly in his thirties, reading out his own entry: precise, dry "
               f"and matter-of-fact, a clear medium voice, {ENG}.",
    'izard': f"An English planter and colonial commissioner in his forties, reading the board's orders: formal, firm and "
             f"a little weary, a measured low voice, {ENG}.",
    'boltzius': "A German Lutheran pastor in his late thirties, speaking for his congregation of farmers: earnest, warm "
                "and plain, a steady medium voice, a German accent of the 1700s.",
    'oglethorpe': f"An English gentleman soldier of about forty-three, governing a young colony: brisk, confident and "
                  f"commanding, a strong clear voice, {ENG}.",
    # Chapter XV: Salem, 1692. All five were English-born or raised in English speech; the accent stays {ENG}
    'parris': f"An English minister of about thirty-nine in a small farming parish, anxious and aggrieved, reading "
              f"from his own church book: earnest, tight and a little defensive, a medium voice, {ENG}.",
    'hathorne': f"An English magistrate of about fifty, questioning a prisoner: stern, clipped and certain, a hard "
                f"low voice, {ENG}.",
    'fisk': f"An English farmer of about forty, foreman of a jury, explaining a hard decision in a letter: plain, "
            f"careful and troubled, a steady medium voice, {ENG}.",
    'easty': f"An English farm wife of about fifty-eight, condemned and writing to her judges: calm, dignified and "
             f"grieved but steady, a soft clear mature female voice, {ENG}.",
    'sewall': f"An English merchant and judge of about forty-five, confessing a wrong before his church: grave, "
              f"humble and sincere, a warm low voice, {ENG}.",
}
REEL_GAP = 0.6


def lines_by_who():
    d = json.load(open(os.path.join(HERE, 'voice_lines.json'), encoding='utf-8'))
    out = {}
    for c in d['chunks']:
        if c['w'] in CAST and not junk(c['t']):
            out.setdefault(c['w'], []).append(c['t'])
    return out


def ref_line(lines):
    """The reference: a full sentence of his own, 12-30 words, so the clone hears him at a natural length."""
    good = [t for t in lines if 12 <= len(t.split()) <= 30 and t.strip()[-1:] in '.!?"\u201d']
    return say_form(sorted(good or lines, key=lambda t: abs(len(t.split()) - 20))[0])


def design(who_only, limit):
    from qwen_tts import Qwen3TTSModel
    os.makedirs(CAST_DIR, exist_ok=True)
    m = Qwen3TTSModel.from_pretrained(DESIGN, device_map='cuda:0', dtype=torch.bfloat16, attn_implementation='sdpa')
    by = lines_by_who()
    refs, reel, sr0 = {}, [], None
    for who, desc in CAST.items():
        if who_only and who not in who_only or who not in by:
            continue
        text = ref_line(by[who])
        torch.manual_seed(1607)
        wavs, sr = m.generate_voice_design(text=text, instruct=desc, language='English')
        sf.write(os.path.join(CAST_DIR, who + '.wav'), wavs[0], sr)
        refs[who] = {'text': text, 'desc': desc}
        reel += [wavs[0], np.zeros(int(sr * REEL_GAP), dtype=wavs[0].dtype)]
        sr0 = sr
        print(time.strftime('%H:%M:%S'), 'designed', who, f'{len(wavs[0]) / sr:.1f}s', flush=True)
    old = {}
    p = os.path.join(CAST_DIR, 'refs.json')
    if os.path.exists(p):
        old = json.load(open(p, encoding='utf-8'))
    old.update(refs)
    json.dump(old, open(p, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    if reel:
        sf.write(os.path.join(CAST_DIR, 'cast_reel.wav'), np.concatenate(reel), sr0)
    print('DONE design', len(refs))


def clone(who_only, limit):
    from qwen_tts import Qwen3TTSModel
    refs = json.load(open(os.path.join(CAST_DIR, 'refs.json'), encoding='utf-8'))
    donep = os.path.join(CAST_DIR, 'done.json')
    done = json.load(open(donep, encoding='utf-8')) if os.path.exists(donep) else {}
    m = Qwen3TTSModel.from_pretrained(BASE, device_map='cuda:0', dtype=torch.bfloat16, attn_implementation='sdpa')
    by = lines_by_who()
    n = 0
    for who, lines in by.items():
        if who_only and who not in who_only or who not in refs:
            continue
        prompt = m.create_voice_clone_prompt(ref_audio=os.path.join(CAST_DIR, who + '.wav'), ref_text=refs[who]['text'])
        for t in lines:
            hid = fnv1a(t)
            if done.get(hid, {}).get('t') == t and done[hid].get('w') == who:
                continue
            torch.manual_seed(1607)
            wavs, sr = m.generate_voice_clone(text=say_form(t), language='English', voice_clone_prompt=prompt)
            wav = os.path.join(tempfile.gettempdir(), f'sh_cast_{hid}.wav')
            sf.write(wav, wavs[0], sr)
            r = subprocess.run([OPUS, '--quiet', '--bitrate', '20', '--speech', wav, os.path.join(OUT, hid + '.ogg')],
                               capture_output=True, text=True)
            os.remove(wav)
            if r.returncode:
                print('FAIL opus', who, hid, flush=True)
                continue
            done[hid] = {'w': who, 't': t}
            n += 1
            if n % 25 == 0:
                json.dump(done, open(donep, 'w', encoding='utf-8'), ensure_ascii=False)
                print(time.strftime('%H:%M:%S'), 'cloned', n, 'latest', who, flush=True)
            if limit and n >= limit:
                break
        if limit and n >= limit:
            break
    json.dump(done, open(donep, 'w', encoding='utf-8'), ensure_ascii=False)
    ids = sorted(f[:-4] for f in os.listdir(OUT) if f.endswith('.ogg'))
    json.dump({'v': 1, 'ids': ids}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('DONE clone', n, 'lines;', len(ids), 'files listed')


if __name__ == '__main__':
    argv = sys.argv[1:]
    opt = lambda k: argv[argv.index(k) + 1] if k in argv else None
    who = set((opt('--who') or '').split(',')) - {''}
    lim = int(opt('--limit') or 0)
    {'design': design, 'clone': clone}[argv[0]](who, lim)
