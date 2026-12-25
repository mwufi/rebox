"""Do two names look like one person's? Used only to suggest reviews, never to merge."""

from __future__ import annotations

from itertools import combinations

_NICKNAMES = (
    "alexander alex sasha", "alexandra alex sasha", "andrew andy drew", "anthony tony", "benjamin ben",
    "catherine kate cathy katie", "charles charlie chuck", "christina chris tina", "christopher chris",
    "daniel dan danny", "david dave", "deborah deb debbie", "edward ed eddie ted", "elizabeth liz beth eliza",
    "eugene gene", "frederick fred", "gregory greg", "james jim jimmy", "jeffrey jeff", "jennifer jen jenny",
    "jessica jess", "john jack johnny", "jonathan jon", "joseph joe", "joshua josh",
    "katherine kate kathy katie",
    "kenneth ken", "lawrence larry", "margaret maggie meg peggy", "matthew matt", "michael mike mick",
    "nathaniel nate nathan", "nicholas nick", "patricia pat trish", "patrick pat", "peter pete",
    "philip phil", "rebecca becca", "richard rick dick rich", "robert bob rob bobby", "ronald ron",
    "samantha sam", "samuel sam", "stephanie steph", "stephen steve", "steven steve", "susan sue",
    "theodore ted theo", "thomas tom", "timothy tim", "victoria vicky", "vincent vince", "walter walt",
    "william bill will", "zachary zach",
)  # fmt: skip
_SAME_FIRST = frozenset(frozenset(pair) for line in _NICKNAMES for pair in combinations(line.split(), 2))


def same_first_name(a: str, b: str) -> bool:
    """``jon`` / ``jonathan``, ``j`` / ``jane``, ``bob`` / ``robert``."""
    short, long = sorted((a, b), key=len)
    if len(short) != 2 and long.startswith(short):
        return True
    return frozenset((a, b)) in _SAME_FIRST


def near_names(a: str, b: str) -> bool:
    """Different spellings of what may be one name: the same last name and compatible first names.
    Takes normalized names; a middle name counts only when both have one."""
    x, y = a.split(), b.split()
    if len(x) < 2 or len(y) < 2 or x[-1] != y[-1] or not same_first_name(x[0], y[0]):
        return False
    return len(x) == 2 or len(y) == 2 or same_first_name(x[1], y[1])
