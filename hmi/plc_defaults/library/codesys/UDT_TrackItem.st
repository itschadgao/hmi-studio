TYPE UDT_TrackItem :
STRUCT
    Present         : BOOL;                    // 有工件
    Id              : DINT;                    // 工件编号
    Code            : INT;                     // 类型或配方号
    Value           : REAL;                    // 随工件携带的数值，如重量
    Ng              : BOOL;                    // 不良标记
END_STRUCT
END_TYPE
