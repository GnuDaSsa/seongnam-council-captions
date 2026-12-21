"""Select a local recording and its reference in the council archive."""
from datetime import datetime
from pathlib import Path
import subprocess
import sys
import tkinter as tk
from tkinter import filedialog, ttk, messagebox
import webbrowser
from vod_cohere import DATA, reference


def options():
    items = {}
    for f in sorted((DATA / 'vod-transcripts').glob('*.json')):
        meeting, _ = reference(f.stem)
        items[f"{meeting['date']}   {meeting['title']}   (VOD {f.stem})"] = f.stem
    return items


def main():
    window = tk.Tk()
    window.title('성남시의회 영상과 회의록 대조')
    box = ttk.Frame(window, padding=24)
    box.pack(fill='both', expand=True)
    choices = options()
    ttk.Label(box, text='영상에 해당하는 회의를 선택하세요.').pack(anchor='w')
    selection = ttk.Combobox(box, state='readonly', values=list(choices), width=65)
    selection.pack(pady=10)
    ttk.Label(box, text='원본 영상에서 녹음이 시작된 위치(초)  ·  전체 영상은 0').pack(anchor='w')
    offset = ttk.Entry(box)
    offset.insert(0, '0')
    offset.pack(anchor='w', pady=8)

    def choose():
        if selection.get() not in choices or not offset.get().isascii() or not offset.get().isdigit():
            messagebox.showerror('입력 확인', '회의와 시작 위치(0 이상의 정수)를 확인하세요.')
            return
        file = filedialog.askopenfilename(filetypes=[('영상과 녹음','*.wav *.mp4 *.m4a *.ts *.mp3 *.mkv *.webm')])
        if not file:
            return
        mid = choices[selection.get()]
        if not messagebox.askokcancel('회의 확인', selection.get() + '\n' + Path(file).name +
                                      '\n이 회의의 녹음이 맞는지 확인하세요.'):
            return
        out = Path.cwd() / ('review-' + mid + '-' + datetime.now().strftime('%Y%m%d-%H%M%S'))
        window.withdraw()
        status = subprocess.run([sys.executable, '-B', '-X', 'utf8',
                                 str(Path(__file__).with_name('vod_cohere.py')), *sys.argv[1:],
                                 '--out', str(out), '--clip', mid, offset.get(), file])
        if status.returncode:
            messagebox.showerror('분석 중단', '실행 창의 오류와 저장된 구간을 확인하세요.')
        else:
            webbrowser.open((out/'index.html').as_uri())
        window.destroy()

    ttk.Button(box, text='녹음 또는 영상 파일 선택 후 대조', command=choose).pack(pady=12)
    window.mainloop()


if __name__ == '__main__':
    main()
