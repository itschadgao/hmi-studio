// 数组查找
FUNCTION FC_FindDint : INT
// 在 DINT 数组中从前往后查找，返回第一个相等元素的下标，没有找到时返回 -1
VAR_INPUT
    Values          : ARRAY[0..99] OF DINT;    // 被查找的数组
    Count           : INT;                     // 参与查找的个数 0~100
    Target          : DINT;                    // 要找的值
END_VAR
VAR_OUTPUT
    Found           : BOOL;                    // 已找到
END_VAR
VAR
    n               : INT;
    i               : INT;
    hit             : INT;
END_VAR

n := Count;
IF n > 100 THEN
    n := 100;
END_IF;
hit := -1;
FOR i := 0 TO n - 1 DO
    IF Values[i] = Target THEN
        hit := i;
        EXIT;
    END_IF;
END_FOR;
Found := (hit >= 0);
FC_FindDint := hit;
END_FUNCTION
