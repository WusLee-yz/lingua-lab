"""Version checks and updates always share one BEGIN IMMEDIATE transaction."""
import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from fastapi.responses import JSONResponse

from .auth import authenticated, current_user, database, owner, read_headers
from .db import GRAMMAR_KEY, now, remember_grammar_ids
from .profiles import StrictModel

router = APIRouter(prefix="/api/kv")
Scope = Literal["user", "app"]


class Write(StrictModel):
    value: Any
    ifVersion: str | None = None
    onlyIfAbsent: bool = False


def address(key, uid=None):
    if uid is None:
        return "kv_app", "key=?", (key,)
    return "kv_user", "key=? AND user_id=?", (key, uid)


def get(con, key, uid=None):
    table, where, args = address(key, uid)
    row = con.execute(f"SELECT * FROM {table} WHERE {where}", args).fetchone()
    if row:
        return dict(key=key, value=json.loads(row["value_json"]),
                    version=str(row["version"]), updated_at=row["updated_at"])
    return None


def put(con, key, value, uid=None):
    if uid is None and key == GRAMMAR_KEY:
        remember_grammar_ids(con, value)
    table, _, args = address(key, uid)
    cols = "key" if uid is None else "key,user_id"
    stamp = now()
    params = (*args, json.dumps(value, ensure_ascii=False, allow_nan=False), stamp)
    row = con.execute(
        f"INSERT INTO {table}({cols},value_json,updated_at,version) VALUES ({','.join('?' * len(params))},1) "
        "ON CONFLICT DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,"
        "version=version+1 RETURNING version", params).fetchone()
    return dict(key=key, version=str(row[0]), updated_at=stamp)


def remove(con, key, uid=None):
    table, where, args = address(key, uid)
    return con.execute(f"DELETE FROM {table} WHERE {where}", args).rowcount


def conflict(con, key, uid, version, match, absent):
    table, where, args = address(key, uid)
    row = con.execute(f"SELECT version FROM {table} WHERE {where}", args).fetchone()
    current = str(row[0]) if row else None
    if ((absent and row) or (version is not None and version != current)
            or (match is not None and (not row or match != "*" and match.strip('"') != current))):
        return JSONResponse({"detail": "version_conflict", "current_version": current}, status_code=412)


def session_uid(user, expected):
    uid = authenticated(user)["id"]
    if expected is not None and str(uid) != expected.strip():
        raise HTTPException(401, "session_user_mismatch")
    return uid


@router.get("/{scope}/{key:path}")
def read(scope: Scope, key: str, response: Response, db=Depends(database), user=Depends(current_user),
         x_expected_user_id: str | None = Header(None)):
    with db.connect() as con:
        headers = {}
        if scope == "app":
            # The cache policy and content must come from the same snapshot.
            con.execute("BEGIN")
            headers = read_headers(con, user)
            response.headers.update(headers)
            uid = None
        else:
            uid = session_uid(user, x_expected_user_id)
        result = get(con, key, uid)
        if not result:
            raise HTTPException(404, "missing_key", headers=headers)
        return result


def writer(scope: Scope, user=Depends(authenticated), x_expected_user_id: str | None = Header(None)):
    if scope == "user":
        return session_uid(user, x_expected_user_id)
    owner(user)
    return None


@router.put("/{scope}/{key:path}")
def write(key: str, data: Write, if_match: str | None = Header(None),
          db=Depends(database), uid=Depends(writer)):
    with db.connect(write=True) as con:
        return (conflict(con, key, uid, data.ifVersion, if_match, data.onlyIfAbsent)
                or put(con, key, data.value, uid))


@router.delete("/{scope}/{key:path}")
def delete(key: str, ifVersion: str | None = None, onlyIfAbsent: bool = False,
           if_match: str | None = Header(None), db=Depends(database), uid=Depends(writer)):
    with db.connect(write=True) as con:
        error = conflict(con, key, uid, ifVersion, if_match, onlyIfAbsent)
        if error:
            return error
        if not remove(con, key, uid):
            raise HTTPException(404, "missing_key")
        return {"ok": True}
