"""Build ERDs from repository migrations and render PlantUML locally."""
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent.parent
COL_TYPES = r'(?:real\[\]|real|uuid|text|bigint|integer|int|smallint|boolean|timestamptz|date|jsonb|bytea)'


def _entity_alias(name: str) -> str:
    return 'auth_users' if name == 'auth.users' else name.replace('.', '_')


def _is_required(suffix: str, pk: bool) -> bool:
    if pk:
        return True
    cleaned = re.sub(r'\bcheck\s*\(.*', '', suffix, flags=re.S | re.I)
    return bool(re.search(r'\bnot\s+null\b', cleaned, flags=re.I))


def schema():
    tables = {}
    for migration in sorted((REPO / 'supabase/migrations').glob('*.sql')):
        sql = re.sub(r'--[^\n]*', '', migration.read_text(encoding='utf-8'))
        for schema_name, name, body in re.findall(
            r'create table (?:if not exists\s+)?(public|app_private)\.(\w+)\s*\((.*?)\n\);', sql, re.S
        ):
            full_name = f'{schema_name}.{name}'
            columns = []
            composite = re.search(r'primary key\s*\(([^)]+)\)', body)
            keys = set(composite[1].replace(' ', '').split(',')) if composite else set()
            for line in body.splitlines():
                match = re.match(rf'\s*(\w+)\s+({COL_TYPES})(?=\s|,|$)(.*)', line)
                if not match:
                    continue
                field, kind, suffix = match.groups()
                pk = field in keys or 'primary key' in suffix
                ref = re.search(r'references (\w+)\.(\w+)(?:\((\w+)\))?', suffix)
                columns.append(dict(
                    name=field,
                    type=kind,
                    pk=pk,
                    required=_is_required(suffix, pk),
                    unique='unique' in suffix,
                    ref=(ref.group(1), ref.group(2), ref.group(3) or 'id') if ref else None,
                ))
            tables[full_name] = columns
        for schema_name, name, body in re.findall(r'alter table (public|app_private)\.(\w+)\s+(.*?);', sql, re.S):
            full_name = f'{schema_name}.{name}'
            if full_name not in tables:
                continue
            existing = {col['name'] for col in tables[full_name]}
            for field, kind, suffix in re.findall(
                rf'add column (?:if not exists\s+)?(\w+)\s+({COL_TYPES})(?=\s|,|$)(.*?)(?=,\s*(?:add|drop)\s+(?:column|constraint)|$)',
                body,
                re.S,
            ):
                if field in existing:
                    continue
                existing.add(field)
                ref = re.search(r'references (\w+)\.(\w+)(?:\((\w+)\))?', suffix)
                tables[full_name].append(dict(
                    name=field,
                    type=kind,
                    pk=False,
                    required=_is_required(suffix, False),
                    unique='unique' in suffix,
                    ref=(ref.group(1), ref.group(2), ref.group(3) or 'id') if ref else None,
                ))
    return tables


def build_erds():
    tables = schema()
    groups = {
        '04-erd': [
            'public.documents',
            'public.document_chunks',
            'public.document_figures',
            'public.knowledge_documents',
            'app_private.knowledge_document_audit',
            'app_private.document_originals',
            'app_private.document_parts',
        ],
        '04a-conversation-erd': [
            'public.conversations',
            'public.messages',
            'public.message_sources',
            'app_private.chat_request_log',
            'app_private.chat_document_scopes',
        ],
        '04b-community-erd': [
            'public.study_groups',
            'public.study_group_members',
            'public.study_group_messages',
            'app_private.study_group_reactions',
            'public.notifications',
        ],
        '04c-operations-erd': [
            'public.profiles',
            'public.user_roles',
            'app_private.admin_audit_log',
            'public.learning_plans',
            'public.study_cards',
            'public.practice_attempts',
            'public.course_lessons',
            'public.course_progress',
            'public.study_activity_days',
            'public.jobs',
            'public.worker_heartbeats',
            'app_private.storage_quota_limits',
            'app_private.storage_usage_monthly',
        ],
    }
    expected = {table for group in groups.values() for table in group}
    diff = set(tables) ^ expected
    assert not diff, f'ERD table coverage changed: {sorted(diff)}'
    refs = 0
    for filename, owned in groups.items():
        parents = {f"{column['ref'][0]}.{column['ref'][1]}" for table in owned for column in tables[table] if column['ref']}
        selected = sorted(set(owned) | parents)
        lines = ['@startuml', '!include style.iuml']
        if filename == '04-erd':
            lines.append('left to right direction')
        lines.extend(['hide circle', 'skinparam linetype polyline'])
        for table in selected:
            alias = _entity_alias(table)
            fields = tables[table] if table in owned else [dict(name='id', type='uuid', pk=True, required=True, unique=False, ref=None)]
            lines.append(f'entity "{table}" as {alias} {{')
            for col in fields:
                marks = [mark for mark, present in [('PK', col['pk']), ('FK', col['ref']), ('UK', col['unique'])] if present]
                tags = ' '.join(f'<<{mark}>>' for mark in marks)
                lines.append(f"  {'* ' if col['required'] else ''}{col['name']} : {col['type']} {tags}".rstrip())
            lines.append('}')
        for table in owned:
            pk = {c['name'] for c in tables[table] if c['pk']}
            table_alias = _entity_alias(table)
            for col in tables[table]:
                if not col['ref']:
                    continue
                parent = f"{col['ref'][0]}.{col['ref'][1]}"
                parent_alias = _entity_alias(parent)
                left = '||' if col['required'] else '|o'
                right = 'o|' if col['unique'] or pk == {col['name']} else 'o{'
                connector = '--' if col['pk'] else '..'
                lines.append(f"{parent_alias} {left}{connector}{right} {table_alias} : {col['name']}")
                refs += 1
        lines.append('@enduml')
        (ROOT / f'{filename}.puml').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(f'ERD coverage: {len(tables)} tables (public + app_private), {refs} foreign keys', flush=True)


def main():
    runpy.run_path(str(ROOT / 'functional-decomposition.py'), run_name='__main__')
    build_erds()
    java = os.environ.get('JAVA_BIN') or shutil.which('java')
    if not java:
        java = next((str(p) for p in (REPO / '.cache/plantuml').glob('*/bin/java.exe')), None)
    jar = Path(os.environ.get('PLANTUML_JAR', str(REPO / '.cache/plantuml/plantuml.jar')))
    if not java or not jar.is_file():
        raise SystemExit('Set JAVA_BIN and PLANTUML_JAR. See docs/diagrams/README.md.')
    sources = sorted(ROOT.glob('*.puml'))
    env = os.environ.copy()
    env.setdefault('PLANTUML_LIMIT_SIZE', '16384')
    subprocess.run([java, '-Djava.awt.headless=true', '-jar', str(jar), '-charset', 'UTF-8',
                    '-failfast2', '-tsvg', *map(str, sources)], cwd=ROOT, env=env, check=True)
    for source in sources:
        svg = source.with_suffix('.svg')
        content = svg.read_text(encoding='utf-8')
        if 'Syntax Error' in content or 'An error has occurred' in content:
            raise SystemExit(f'PlantUML error in {source.name}')
        start = content.index('>', content.index('<svg')) + 1
        content = content[:start] + '<rect width="100%" height="100%" fill="#ffffff"/>' + content[start:]
        svg.write_text(content, encoding='utf-8')
    subprocess.run([java, '-Djava.awt.headless=true', '-jar', str(jar), '-charset', 'UTF-8',
                    '-Sdpi=180', '-failfast2', '-tpng', *map(str, sources)], cwd=ROOT, env=env, check=True)
    print(f'Rendered {len(sources)} SVG and PNG diagrams', flush=True)


if __name__ == '__main__':
    main()
