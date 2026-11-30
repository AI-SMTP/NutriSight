import { Link } from "react-router";

import styles from "./RoleSelect.module.css";
import { PATHS } from "./screens";

type Role = { name: string; screen: string; to: string };

const ROLES: readonly Role[] = [
  { name: "영양사", screen: "① 기준 식전 사진", to: PATHS.baseline },
  { name: "요양보호사", screen: "② 식후 사진", to: PATHS.postMeal },
  { name: "의사", screen: "③ 환자별 대시보드", to: PATHS.doctor },
  { name: "처리 상태", screen: "④ 시스템 처리 상태", to: PATHS.status },
];

/** 역할 선택(/). 고른 역할은 저장하지 않는다(URL이 곧 화면). */
export function RoleSelect() {
  return (
    <div className={styles.screen}>
      <ul className={styles.list}>
        {ROLES.map((role) => (
          <li key={role.to}>
            <Link to={role.to} className={styles.roleLink}>
              <span className={styles.name}>{role.name}</span>
              <span className={styles.detail}>{role.screen}</span>
            </Link>
          </li>
        ))}
      </ul>
      <Link to={PATHS.cameraCheck} className={styles.cameraLink}>
        촬영 확인
      </Link>
    </div>
  );
}
