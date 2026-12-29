import { type ContestSchedule, findExposures } from '@/server/authorization/policy';
import { App } from 'antd';

interface ContestFormValues {
  // 日時の入力欄は dayjs、変えていない値は文字列か Date になる
  startAt: { toString(): string };
  endAt: { toString(): string };
  visibility: ContestSchedule['visibility'];
}

const toSchedule = ({ startAt, endAt, visibility }: ContestFormValues): ContestSchedule => ({
  startAt: new Date(startAt.valueOf() as string | number),
  endAt: new Date(endAt.valueOf() as string | number),
  visibility,
});

/** 保存するとすぐに問題や提出が見えるようになるときに、何が誰に見えるかを示して確認する */
export function useConfirmExposure() {
  const { modal } = App.useApp();
  return async (before: ContestFormValues | null, after: ContestFormValues) => {
    const exposures = findExposures(before && toSchedule(before), toSchedule(after));
    if (exposures.length === 0) return true;
    return await modal.confirm({
      title: '保存すると、すぐに次の内容が見えるようになります',
      content: (
        <ul>
          {exposures.map((exposure) => (
            <li key={exposure}>{exposure}</li>
          ))}
        </ul>
      ),
      okText: '公開して保存',
      cancelText: 'キャンセル',
      width: 560,
    });
  };
}
