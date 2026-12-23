// 数组排序
FUNCTION FC_SortReal : INT
// 对 REAL 数组的前 Count 个元素就地排序，返回实际参与排序的个数
// - 插入排序，相等的元素保持原来的先后；32 个元素最多约 500 次比较
// - Order 给出排序后每个位置对应的原下标，可用来同步调整其他数组
VAR_INPUT
    Count           : INT;                     // 参与排序的个数 0~32
    Descending      : BOOL;                    // 1=从大到小，0=从小到大
END_VAR
VAR_OUTPUT
    Order           : ARRAY[0..31] OF INT;     // 排序后各位置的原下标
END_VAR
VAR_IN_OUT
    Values          : ARRAY[0..31] OF REAL;    // 要排序的数组，结果写回原处
END_VAR
VAR
    idx             : ARRAY[0..31] OF INT;
    n               : INT;
    i               : INT;
    j               : INT;
    held            : REAL;
    heldIdx         : INT;
    moving          : BOOL;
END_VAR

n := Count;
IF n < 0 THEN
    n := 0;
ELSIF n > 32 THEN
    n := 32;
END_IF;
FOR i := 0 TO 31 DO
    idx[i] := i;
END_FOR;

FOR i := 1 TO n - 1 DO
    held := Values[i];
    heldIdx := idx[i];
    j := i;
    moving := TRUE;
    WHILE moving DO
        moving := FALSE;
        IF j > 0 THEN
            IF (Descending AND (Values[j - 1] < held)) OR (NOT Descending AND (Values[j - 1] > held)) THEN
                Values[j] := Values[j - 1];
                idx[j] := idx[j - 1];
                j := j - 1;
                moving := TRUE;
            END_IF;
        END_IF;
    END_WHILE;
    Values[j] := held;
    idx[j] := heldIdx;
END_FOR;

FOR i := 0 TO 31 DO
    Order[i] := idx[i];
END_FOR;
FC_SortReal := n;
END_FUNCTION
