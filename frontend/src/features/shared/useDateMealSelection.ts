/**
 * 날짜·끼니 선택(화면 ①④ 공통). 날짜 기본값은 시연일(`useDemoDate`), 끼니 기본값은 화면에 들어온 순간의
 * 시각 규칙(`defaultMeal`)이다. 사용자가 날짜를 고르기 전에는 시연일을 쓰고, 시연일이 준비되기 전에는
 * 날짜가 `null`이다.
 */
import { useState } from "react";

import type { Meal } from "../../api/provisional";
import { defaultMeal } from "./defaultMeal";
import { useDemoDate } from "./useDemoDate";

export function useDateMealSelection() {
  const demo = useDemoDate();
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [meal, setMeal] = useState<Meal>(() => defaultMeal(new Date()));
  const date = demo.status === "ready" ? (pickedDate ?? demo.date) : null;
  return { demo, date, meal, setPickedDate, setMeal };
}
