"""Convert the two specialty insurance Markdown banks to data/specialty.json.

Usage: python3 tools/import-specialty.py tmp/wr.md tmp/ox.md
The original Markdown files are not required to build the app.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import re

OUTPUT = Path(__file__).resolve().parents[1] / 'data' / 'specialty.json'
COUNTS = {
    'WR': [2, 15, 7, 7, 16, 14, 18, 8, 14, 10, 12, 13, 11],
    'OX': [21, 28, 18, 17, 21, 15, 27, 15, 26, 19, 17, 17, 17],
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


def parse(path, prefix):
    source = path.read_text(encoding='utf-8-sig')
    intro, *topics = re.split(r'(?m)^## (?=[A-M] )', source)
    require(not re.search(r'(?m)^### ', intro), path)
    questions = []
    rebuilt = []
    for code, topic, count in zip('ABCDEFGHIJKLM', topics, COUNTS[prefix], strict=True):
        title, *blocks = topic.rstrip('\n').split('\n\n### ')
        require(title.startswith(code + ' ') and len(blocks) == count, f'{prefix} topic {code}')
        rebuilt.append('## ' + title)
        for i, block in enumerate(blocks, 1):
            qid, body = block.split('\n\n', 1)
            require(qid == f'{prefix}-{code}-{i:02d}', f'Unexpected ID {qid}')
            q = dict(id=qid, subject='property-insurance', kind='written' if prefix == 'WR' else 'ox')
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
    parser.add_argument('written', type=Path)
    parser.add_argument('ox', type=Path)
    args = parser.parse_args()
    written = parse(args.written, 'WR')
    ox = parse(args.ox, 'OX')
    require(Counter(q['category'] for q in written) == {'기출': 78, '기출 변형': 17, '예상': 52},
            'Written categories do not match the source totals')
    require(Counter(q['answer'] for q in ox) == {'O': 127, 'X': 131}, 'OX totals do not match')
    require({q['topic'] for q in ox} == {q['topic'] for q in written}, 'Topic labels differ')
    keywords = sum(len(q['keywords']) for q in written)
    require(keywords == 871, 'Unexpected number of self-check keywords')
    bank = ox + written
    OUTPUT.write_text(json.dumps(bank, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(ox)} OX, {len(written)} written, {keywords} keywords. Markdown round trip verified.')


if __name__ == '__main__':
    main()
