"""国服干员首次实装版本索引。头像文件名来自终末地官网干员情报页。"""

from dataclasses import dataclass
from datetime import date, datetime

from app.core.timeutil import BEIJING

OFFICIAL_AVATAR_BASE = "https://web.hycdn.cn/endfield/official-v4/_next/static/media/"


@dataclass(frozen=True)
class OperatorRelease:
    char_id: str
    avatar: str | None
    available_at: datetime | None = None
    official_name: str | None = None


@dataclass(frozen=True)
class VersionRelease:
    version: str
    name: str
    released_on: date
    operators: tuple[OperatorRelease, ...]


# 公测基础名单取自上线时的 EndfieldData，后续版本以国服更新说明核验。
# 下方公告编号对应 https://endfield.hypergryph.com/news/<编号>。
RELEASES = (
    # 7231（公测日期）、1188 / 8561 / 7226（公测三期特许寻访）
    VersionRelease(
        "1.0",
        "公测",
        date(2026, 1, 22),
        (
            OperatorRelease("chr_0002_endminm", "endministrator1.c391b13d.png"),
            OperatorRelease("chr_0004_pelica", "prelica.d0bbdb53.png"),
            OperatorRelease("chr_0005_chen", "chen.b0afd1ba.png"),
            OperatorRelease("chr_0006_wolfgd", "wulfgard.609a252f.png"),
            OperatorRelease("chr_0007_ikut", "arclight.e31580d7.png"),
            OperatorRelease("chr_0009_azrila", "ember.6391acf9.png"),
            OperatorRelease("chr_0011_seraph", "xaihi.9ba3eb36.png"),
            OperatorRelease("chr_0012_avywen", "avywenna.2a592659.png"),
            OperatorRelease(
                "chr_0013_aglina", "gilberta.724f3503.png", available_at=datetime(2026, 2, 7, 12, tzinfo=BEIJING)
            ),
            OperatorRelease("chr_0014_aurora", "snowshine.bb2c0bdc.png"),
            OperatorRelease("chr_0015_lifeng", "lifeng.ef41bc3a.png"),
            OperatorRelease("chr_0016_laevat", "laevatain.edd103d4.png"),
            OperatorRelease(
                "chr_0017_yvonne", "yvonne.9695c304.png", available_at=datetime(2026, 2, 24, 12, tzinfo=BEIJING)
            ),
            OperatorRelease("chr_0018_dapan", "dapan.7cdb6a4e.png"),
            OperatorRelease("chr_0019_karin", "akekuri.3603d013.png"),
            OperatorRelease("chr_0020_meurs", "catcher.bc6bcfaa.png"),
            OperatorRelease("chr_0021_whiten", "estella.38c423af.png"),
            OperatorRelease("chr_0022_bounda", "fluorite.5a8add29.png"),
            OperatorRelease("chr_0023_antal", "antal.763c87e4.png"),
            OperatorRelease("chr_0024_deepfin", "alesh.d7f457d2.png"),
            OperatorRelease("chr_0025_ardelia", "ardelia.565c75af.png"),
            OperatorRelease("chr_0026_lastrite", "lastrite.3860f541.png"),
            OperatorRelease("chr_0029_pograni", "pogranichnik.80f2ddbb.png"),
        ),
    ),
    # 6003
    VersionRelease(
        "1.1",
        "新潮起，故渊离",
        date(2026, 3, 12),
        (
            OperatorRelease("chr_0027_tangtang", "tangtang.b5cd99e9.png"),
            OperatorRelease(
                "chr_0028_wulfa", "rossi.c58b721b.png", available_at=datetime(2026, 3, 29, 12, tzinfo=BEIJING)
            ),
        ),
    ),
    # 9343
    VersionRelease(
        "1.2",
        "春晓时",
        date(2026, 4, 17),
        (OperatorRelease("chr_0030_zhuangfy", "zhuangfy.50a608b8.png"),),
    ),
    # 0439
    VersionRelease(
        "1.3",
        "寻遗散记",
        date(2026, 6, 5),
        (
            OperatorRelease("chr_0031_mifu", "mifu.e1d79970.png"),
            OperatorRelease(
                "chr_0033_camille", "camille.a26b2443.png", available_at=datetime(2026, 6, 26, 12, tzinfo=BEIJING)
            ),
        ),
    ),
    # 9335
    VersionRelease(
        "1.4",
        "向渊行",
        date(2026, 7, 16),
        (
            OperatorRelease("chr_0032_lizhiyan", "lizhiyan.7ada7b83.png"),
            OperatorRelease(
                "chr_0035_liino", "liino.8d027d2a.png", available_at=datetime(2026, 8, 9, 12, tzinfo=BEIJING)
            ),
        ),
    ),
    # 2653（噗切娜为馈赠活动奖励）
    VersionRelease(
        "1.5",
        "雪凇幽梦",
        date(2026, 9, 2),
        (
            OperatorRelease("chr_0034_typhoea", "typhoea.87cfb4cd.png"),
            OperatorRelease(
                "chr_0038_purrche", "purrche.d6659019.png", available_at=datetime(2026, 9, 24, 12, tzinfo=BEIJING)
            ),
        ),
    ),
    # 6094
    VersionRelease(
        "1.6",
        "丹青渡",
        date(2026, 10, 15),
        (
            OperatorRelease("chr_0036_jsspsi", "jsspsi.19ec05d9.png"),
            OperatorRelease(
                "chr_0037_minghe", "minghe.372272bd.png", available_at=datetime(2026, 11, 5, 12, tzinfo=BEIJING)
            ),
        ),
    ),
    # 5979（米米诺为行军者的报到馈赠活动奖励）
    VersionRelease(
        "1.7",
        "穿越甚大蘑境与你相逢",
        date(2026, 11, 25),
        (
            OperatorRelease("chr_0040_sweetpie", "sweetpie.b91ebec1.png"),
            OperatorRelease(
                "chr_0039_mimino",
                "mimino.ccea0d7a.png",
                available_at=datetime(2026, 12, 16, 12, tzinfo=BEIJING),
                official_name="米米诺",
            ),
        ),
    ),
)
