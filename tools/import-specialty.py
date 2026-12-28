"""Convert a pair of written and OX Markdown files into an adjuster question bank.

Usage: python3 tools/import-specialty.py tmp/wr.md tmp/ox.md
       python3 tools/import-specialty.py --marine tmp/marine-wr.md tmp/marine-ox.md
The original Markdown files are not required to build the app.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import re

DATA = Path(__file__).resolve().parents[1] / 'data'
SPECIALTY = {
    'file': 'specialty.json', 'subject': 'property-insurance', 'id_prefix': '',
    'topics': 'ABCDEFGHIJKLM',
    'WR': [2, 15, 7, 7, 16, 14, 18, 8, 14, 10, 12, 13, 11],
    'OX': [21, 28, 18, 17, 21, 15, 27, 15, 26, 19, 17, 17, 17],
    'categories': {'기출': 78, '기출 변형': 17, '예상': 52},
    'answers': {'O': 127, 'X': 131}, 'keywords': 871,
}
MARINE = {
    'file': 'marine.json', 'subject': 'marine', 'id_prefix': 'HS-',
    'topics': 'ABCDEFGHIJ',
    'WR': [15, 6, 14, 10, 11, 7, 16, 19, 10, 20],
    'OX': [28, 25, 25, 25, 25, 24, 25, 26, 23, 28],
    'categories': {'기출': 75, '예상': 53},
    'answers': {'O': 128, 'X': 126}, 'keywords': 883,
}
FIELDS = {
    'WR': [('구분', 'category'), ('주제', 'topic'), ('빈출 묶음', 'group'),
           ('배점', 'points'), ('관련 기출', 'reference')],
    'OX': [('주제', 'topic'), ('문제', 'stem'), ('정답', 'answer'),
           ('해설', 'explanation'), ('관련 문제', 'reference')],
}
SECTIONS = [('문제', 'stem'), ('모범답안', 'answer'), ('채점 키워드', 'keywords'), ('해설', 'explanation')]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def parse(path, prefix, spec):
    source = path.read_text(encoding='utf-8-sig')
    intro, *topics = re.split(r'(?m)^## (?=[A-M] )', source)
    require(not re.search(r'(?m)^### ', intro), path)
    questions = []
    rebuilt = []
    for code, topic, count in zip(spec['topics'], topics, spec[prefix], strict=True):
        title, *blocks = topic.rstrip('\n').split('\n\n### ')
        require(title.startswith(code + ' ') and len(blocks) == count, f'{prefix} topic {code}')
        rebuilt.append('## ' + title)
        for i, block in enumerate(blocks, 1):
            qid, body = block.split('\n\n', 1)
            require(qid == f"{spec['id_prefix']}{prefix}-{code}-{i:02d}", f'Unexpected ID {qid}')
            q = dict(id=qid, subject=spec['subject'], kind='written' if prefix == 'WR' else 'ox')
            metadata, *sections = body.split('\n\n#### ')
            for line, (label, key) in zip(metadata.splitlines(), FIELDS[prefix], strict=True):
                q[key] = line.removeprefix(f'- {label}: ')
                require(q[key].strip(), f'{qid}: empty {key}')
            require(q['topic'] == title, f'{qid}: wrong topic')
            rebuilt.append('### ' + qid)
            rebuilt.append('\n'.join(f'- {label}: {q[key]}' for label, key in FIELDS[prefix]))
            for section, (label, key) in zip(sections, SECTIONS if prefix == 'WR' else [], strict=True):
                value = section.removeprefix(label + '\n\n')
                require(value.strip(), f'{qid}: empty {key}')
                if key == 'keywords':
                    q[key] = [line.removeprefix('- ') for line in value.splitlines()]
                    require(all(word.strip() for word in q[key]), f'{qid}: empty keyword')
                    value = '\n'.join('- ' + word for word in q[key])
                else:
                    q[key] = value
                rebuilt.append(f'#### {label}\n\n{value}')
            questions.append(q)
    # Compare the entire question body, including all headings, list indentation and Markdown.
    require(intro + '\n\n'.join(rebuilt) + '\n' == source, f'{path}: Markdown round trip failed')
    return questions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--marine', action='store_true', help='Import HS-prefixed marine questions into data/marine.json')
    parser.add_argument('written', type=Path)
    parser.add_argument('ox', type=Path)
    args = parser.parse_args()
    spec = MARINE if args.marine else SPECIALTY
    written = parse(args.written, 'WR', spec)
    ox = parse(args.ox, 'OX', spec)
    require(Counter(q['category'] for q in written) == spec['categories'],
            'Written categories do not match the source totals')
    require(Counter(q['answer'] for q in ox) == spec['answers'], 'OX totals do not match')
    require({q['topic'] for q in ox} == {q['topic'] for q in written}, 'Topic labels differ')
    keywords = sum(len(q['keywords']) for q in written)
    require(keywords == spec['keywords'], 'Unexpected number of self-check keywords')
    bank = ox + written
    # Keep source round-trip verification above; apply reviewed errata only after import.
    if args.marine:
        errata = json.loads((DATA / 'marine-errata.json').read_text(encoding='utf-8'))
        by_id = {q['id']: q for q in bank}
        allowed = {'answer', 'keywords', 'explanation', 'keywordRevision', 'recheckKeywordIndices'}
        for qid, fields in errata.items():
            require(qid in by_id and set(fields) <= allowed, f'Invalid marine erratum: {qid}')
            q = by_id[qid]
            require(q['kind'] != 'ox' or fields.get('answer', q['answer']) == q['answer'], f'OX key changed: {qid}')
            require('keywords' not in fields or len(fields['keywords']) == len(q['keywords']), f'Keyword count changed: {qid}')
            q.update(fields)
    (DATA / spec['file']).write_text(json.dumps(bank, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(ox)} OX, {len(written)} written, {keywords} keywords. Markdown round trip verified.')


if __name__ == '__main__':
    main()
