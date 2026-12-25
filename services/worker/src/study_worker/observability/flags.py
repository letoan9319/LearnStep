from collections.abc import Iterable, Mapping
import hashlib
import json
import os
import re
import threading
import time

FEATURE_FLAG_KEYS = (
    "ops.direct_deploy_chat",
    "ops.chat_web_search",
    "ops.question_image_ocr",
    "ops.studio_video",
    "ops.r2_uploads",
    "ops.course_ai_exam",
    "feature.study_studio",
    "feature.document_annotations",
    "feature.course_diagnostic",
    "feature.learning_insights",
    "feature.course_sections",
    "feature.study_groups",
    "feature.direct_messages",
    "feature.support_center",
    "feature.ai_message_feedback",
    "feature.system_announcements",
    "feature.learning_personalization",
)

DEFAULT_FEATURE_FLAGS = {key: True for key in FEATURE_FLAG_KEYS}
_KEY_SET = frozenset(FEATURE_FLAG_KEYS)


def compute_rollout_bucket(flag_key: str, user_id: str | None = None) -> int:
    raw = f"{flag_key}:{user_id or ''}".encode("utf-8")
    digest = hashlib.sha256(raw).digest()
    return int.from_bytes(digest[:4], "big") % 100


def _parse_bool(value: object) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in ("true", "1"):
            return True
        if normalized in ("false", "0"):
            return False
    return None


def _key_to_env_name(key: str) -> str:
    return "FEATURE_FLAG_" + re.sub(r"[^a-zA-Z0-9]", "_", key).upper()


def parse_env_flag_overrides(env: Mapping[str, str] | None = None) -> dict[str, bool]:
    source = os.environ if env is None else env
    overrides: dict[str, bool] = {}

    raw_json = (source.get("FEATURE_FLAGS_OVERRIDE") or "").strip()
    if raw_json:
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                for key, value in parsed.items():
                    if key in _KEY_SET:
                        bool_val = _parse_bool(value)
                        if bool_val is not None:
                            overrides[key] = bool_val
        except Exception:
            pass

    for key in FEATURE_FLAG_KEYS:
        env_val = source.get(_key_to_env_name(key))
        if env_val is not None:
            bool_val = _parse_bool(env_val)
            if bool_val is not None:
                overrides[key] = bool_val

    return overrides


def evaluate_flag_rule(
    rule: Mapping[str, object] | None,
    key: str,
    *,
    user_id: str | None = None,
    roles: Iterable[str] | None = None,
    env_overrides: Mapping[str, bool] | None = None,
) -> tuple[bool, str]:
    if env_overrides is not None and key in env_overrides:
        return bool(env_overrides[key]), "ENV_OVERRIDE"

    if not rule:
        return DEFAULT_FEATURE_FLAGS.get(key, True), "FALLBACK_DEFAULT"

    if rule.get("tripped_at") is not None:
        return False, "AUTO_KILL_SWITCH"

    if not bool(rule.get("enabled", True)):
        return False, "DISABLED"

    uid = str(user_id) if user_id else None
    deny_ids = rule.get("deny_user_ids") or []
    if uid and isinstance(deny_ids, (list, tuple, set)) and uid in {str(item) for item in deny_ids}:
        return False, "DENY_LIST"

    allow_ids = rule.get("allow_user_ids") or []
    if uid and isinstance(allow_ids, (list, tuple, set)) and uid in {str(item) for item in allow_ids}:
        return True, "ALLOW_LIST"

    allowed_roles = rule.get("allowed_roles") or []
    if isinstance(allowed_roles, (list, tuple, set)) and len(allowed_roles) > 0:
        user_roles = set(roles or ())
        if not user_roles.intersection({str(role) for role in allowed_roles}):
            return False, "ROLE_MISMATCH"

    rollout = int(rule.get("rollout_percentage", 100) or 0)
    if rollout >= 100:
        return True, "DEFAULT_ON"
    if rollout <= 0:
        return False, "ROLLOUT_0"

    bucket = compute_rollout_bucket(str(rule.get("key") or key), uid)
    if bucket < rollout:
        return True, "ROLLOUT_INCLUDED"
    return False, "ROLLOUT_EXCLUDED"


class WorkerFeatureFlagRegistry:
    def __init__(self, *, ttl_seconds: float = 15.0, clock=time.monotonic, env_provider=None):
        self._ttl_seconds = ttl_seconds
        self._clock = clock
        self._env_provider = env_provider
        self._lock = threading.Lock()
        self._rules: dict[str, dict] = {}
        self._loaded_at: float = 0.0
        self._version: int = 0

    @property
    def snapshot_version(self) -> int:
        with self._lock:
            return self._version

    def invalidate(self) -> None:
        with self._lock:
            self._loaded_at = 0.0

    def sync_from_conn(self, conn) -> bool:
        try:
            row = conn.execute("select public.app_list_feature_flag_rules() as rules").fetchone()
            rules = row.get("rules") if isinstance(row, dict) else None
            if not isinstance(rules, list):
                return False
            parsed_map: dict[str, dict] = {}
            max_version = 0
            for item in rules:
                if isinstance(item, dict) and isinstance(item.get("key"), str):
                    parsed_map[item["key"]] = item
                    version = int(item.get("version") or 0)
                    if version > max_version:
                        max_version = version
            with self._lock:
                self._rules = parsed_map
                self._version = max_version
                self._loaded_at = self._clock()
            return True
        except Exception:
            return False

    def sync_if_stale(self, conn) -> None:
        with self._lock:
            age = self._clock() - self._loaded_at
            stale = self._loaded_at == 0.0 or age >= self._ttl_seconds
        if stale:
            self.sync_from_conn(conn)

    def evaluate(
        self,
        key: str,
        *,
        user_id: str | None = None,
        roles: Iterable[str] | None = None,
    ) -> tuple[bool, str]:
        with self._lock:
            rule = self._rules.get(key)
        env = self._env_provider() if callable(self._env_provider) else None
        overrides = parse_env_flag_overrides(env)
        return evaluate_flag_rule(rule, key, user_id=user_id, roles=roles, env_overrides=overrides)

    def is_enabled(
        self,
        key: str,
        *,
        user_id: str | None = None,
        roles: Iterable[str] | None = None,
    ) -> bool:
        enabled, _reason = self.evaluate(key, user_id=user_id, roles=roles)
        return enabled
