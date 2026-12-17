// 一用一备（两台泵/风机）轮换控制
FUNCTION_BLOCK FB_DutyStandby
// 一用一备（两台泵/风机）轮换控制
// - 自动模式：每次停机后主备互换；可选连续运行满 AlternateTime 后定时切换
// - 主设备故障时自动切到备用设备运行，并在自动模式下把备用设为新的主设备
// - 固定模式：1# 或 2# 固定为主，主故障时备用顶上，故障消除后切回
// - DemandBoth：两台同时运行（如高负荷）
VAR_INPUT
    Demand          : BOOL;                  // 运行请求（一台）
    DemandBoth      : BOOL;                  // 两台同时运行请求
    Fault1          : BOOL;                  // 1# 故障/不可用
    Fault2          : BOOL;                  // 2# 故障/不可用
    Mode            : INT := 0;              // 0 = 自动轮换，1 = 1# 固定为主，2 = 2# 固定为主
    AlternateTime   : TIME := T#0S;          // 连续运行定时切换时间；T#0S = 只在停机时轮换
END_VAR
VAR_OUTPUT
    Run1            : BOOL;                  // 1# 运行命令
    Run2            : BOOL;                  // 2# 运行命令
    LeadPump        : INT;                   // 当前主设备号 1/2
    AllFault        : BOOL;                  // 两台都故障
    DemandNotMet    : BOOL;                  // 有请求但无设备可运行
END_VAR
VAR
    lead            : INT := 1;
    prevDemand      : BOOL;
    altPulse        : BOOL;
    tonAlt          : TON;
END_VAR
VAR_TEMP
    anyDemand       : BOOL;
END_VAR

anyDemand := Demand OR DemandBoth;

IF Mode = 1 THEN
    lead := 1;
ELSIF Mode = 2 THEN
    lead := 2;
ELSE
    IF (lead <> 1) AND (lead <> 2) THEN
        lead := 1;
    END_IF;
    // 停机时轮换
    IF prevDemand AND (NOT anyDemand) THEN
        lead := 3 - lead;
    END_IF;
    // 主设备故障，备用可用 -> 备用转为主
    IF (lead = 1) AND Fault1 AND (NOT Fault2) THEN
        lead := 2;
    ELSIF (lead = 2) AND Fault2 AND (NOT Fault1) THEN
        lead := 1;
    END_IF;
END_IF;

// 连续运行定时切换（仅自动模式）
tonAlt(IN := Demand AND (NOT DemandBoth) AND (Mode = 0) AND (AlternateTime > T#0S) AND (NOT altPulse), PT := AlternateTime);
altPulse := tonAlt.Q;
IF altPulse THEN
    IF ((lead = 1) AND (NOT Fault2)) OR ((lead = 2) AND (NOT Fault1)) THEN
        lead := 3 - lead;
    END_IF;
END_IF;
prevDemand := anyDemand;

Run1 := FALSE;
Run2 := FALSE;
IF DemandBoth THEN
    Run1 := NOT Fault1;
    Run2 := NOT Fault2;
ELSIF Demand THEN
    IF lead = 1 THEN
        IF NOT Fault1 THEN
            Run1 := TRUE;
        ELSIF NOT Fault2 THEN
            Run2 := TRUE;
        END_IF;
    ELSE
        IF NOT Fault2 THEN
            Run2 := TRUE;
        ELSIF NOT Fault1 THEN
            Run1 := TRUE;
        END_IF;
    END_IF;
END_IF;

LeadPump := lead;
AllFault := Fault1 AND Fault2;
DemandNotMet := anyDemand AND (NOT Run1) AND (NOT Run2);
END_FUNCTION_BLOCK
