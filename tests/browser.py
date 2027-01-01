"""Run against a disposable, freshly initialized local stack with Python Playwright."""
import os, secrets
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

url = "http://127.0.0.1:" + str(int(os.getenv("WEB_PORT","8080"))) + "/"
password=secrets.token_urlsafe(21)
errors=[]
def button(page,name):
    return page.get_by_role("button",name=name,exact=True)
def login(p,user,register=False,pw=password):
    button(p,'Create an account' if register else 'Sign in with username').click()
    p.get_by_placeholder('Your username').fill(user)
    p.locator('input[name=password]').fill(pw)
    button(p,'Create account' if register else 'Sign in').click()
    p.locator('.room-row').first.wait_for()
def new(user,width):
    p=b.new_page(viewport={'width':width,'height':844},has_touch=True,is_mobile=True,
                 reduced_motion='reduce' if width==412 else 'no-preference')
    p.set_default_timeout(16000)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(url)
    print("Opened",user)
    p.locator('.splash').wait_for(state='hidden')
    login(p,user,True)
    print("Registered",user)
    return p
def sizes(p,chat=False):
    for w,h in [(320,568),(375,667),(390,844),(412,915),(430,932),(768,1024),(1366,768),(667,326)]:
        p.set_viewport_size({'width':w,'height':h})
        p.wait_for_timeout(150)
        assert p.evaluate('document.documentElement.scrollWidth')<=w,(w,'overflow')
        if chat:
            box=p.locator('.chat-composer').bounding_box()
            assert box['y']+box['height']<=h+1,(w,h,box)
    p.set_viewport_size({'width':390,'height':844})
def live(p):
    p.get_by_text('Live',exact=True).wait_for()
def say(p,other,txt):
    p.locator("textarea").fill(txt)
    button(p,'Send message').click()
    for page in [other,p]: expect(page.get_by_text(txt,exact=True)).to_have_count(1,timeout=12000)
def file(p,other,name,data):
    button(p,'Attachment and timer').click()
    p.locator('input[type=file]').set_input_files({'name':name,'mimeType':'application/octet-stream','buffer':data})
    button(p,'Send file').click()
    with other.expect_download() as dl:other.locator(".download-file").filter(has_text=name).click()
    assert Path(dl.value.path()).read_bytes()==data
def room(p,name):
    p.locator('button.room-row').filter(has_text=name).first.click()
def back(p):
    button(p,'Chats').click()
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.getenv('BROWSER_BIN'))
    try:
        a=new('viva_alice',390)
        c=new('viva_bob',412)
        sizes(a)
        a.wait_for_function('!!navigator.serviceWorker.controller',timeout=12000)
        assert a.request.get(url+'manifest.webmanifest').json()['display']=='standalone'
        print('PASS registration, splash, standalone manifest, service worker, inbox widths')
        button(a,"New group").click()
        a.get_by_placeholder("e.g. study-group").fill("OS-Lab")
        button(a,"Create group").click()
        live(a)
        button(c,"Join OS-Lab").click()
        live(c)
        expect(a.locator('.chat-presence')).to_contain_text('2 online')
        say(a,c,'Study group after class?')
        say(c,a,'Yes, see you there.')
        file(a,c,'lab.png',Path('frontend/public/icon-192.png').read_bytes())
        button(c,'Attachment and timer').click()
        c.get_by_label("Message lifetime").select_option('30')
        say(c,a,'See you in the library')
        sizes(a,True)
        print('PASS group, presence, delivery, file, composer bounds')
        c.on('dialog',lambda d:d.accept())
        button(c,'Leave group').click()
        button(c,'Join OS-Lab').wait_for()
        c.get_by_role('searchbox').fill('viva_alice')
        c.get_by_text('Start private chat').click()
        button(c,'Both keys match').wait_for()
        expect(a.get_by_text('See you in the library')).to_have_count(0,timeout=37000)
        back(a)
        room(a,'OS-Lab')
        live(a)
        expect(a.locator('article')).to_have_count(3)
        back(a)
        room(a,'@viva_bob')
        button(a,'Both keys match').wait_for()
        assert a.locator('code').all_text_contents()==c.locator('code').all_text_contents()[::-1]
        for p in (a,c):
            button(p,'Both keys match').click()
            live(p)
        say(a,c,'Private lab question')
        say(c,a,'Private reply')
        file(a,c,'private.txt',b'confidential chapter six '*15000)
        print('PASS expiry and refreshed history, verified peer keys, two-way private chat, multi-part encrypted file')
        c.context.set_offline(True)
        c.locator('.offline').wait_for()
        c.context.set_offline(False)
        live(c)
        say(c,a,'Back online')
        a.reload()
        login(a,'viva_alice')
        room(a,'@viva_bob')
        live(a)
        a.get_by_text('Private reply',exact=True).wait_for()
        back(a)
        button(a,'Account security').click()
        a.locator('input[name=password]').fill(password)
        button(a,'Generate recovery code').click()
        code=a.get_by_test_id('recovery').inner_text()
        back(a)
        button(a,'Sign out').click()
        button(a,'Sign in with username').click()
        button(a,'Use recovery code').click()
        a.locator('input[name=username]').fill('viva_alice')
        a.locator('input[name=code]').fill(code)
        a.locator('input[name=password]').fill(password+'x')
        button(a,'Reset password').click()
        button(a,'Back to sign in').click()
        a.reload()
        login(a,'viva_alice',False,password+'x')
        fresh=b.new_page(reduced_motion="reduce")
        fresh.goto(url)
        login(fresh,'viva_alice',False,password+'x')
        room(fresh,'@viva_bob')
        fresh.locator('[role=alert]').wait_for()
        assert fresh.locator('textarea').count()==0
        fresh.on('dialog',lambda d:d.accept())
        button(fresh,'Account security').click()
        fresh.locator('input[name=password]').fill(password+'x')
        button(fresh,'Replace device key').click()
        fresh.locator('code').first.wait_for()
        c.locator("textarea").fill("Should remain unsent")
        button(c,"Send message").click()
        c.get_by_text("Device key changed.",exact=False).wait_for()
        back(c)
        room(c,'@viva_alice')
        c.get_by_text('Contact key changed').wait_for()
        assert c.locator('textarea').count()==0
        assert a.evaluate("caches.keys().then(async names=>{for(const n of names){for(const req of await (await caches.open(n)).keys())if(new URL(req.url).pathname.startsWith('/api'))return false}return true})")
        print("PASS key rotation stops sends and requires re-verification, no API cache")
        assert not errors,errors
        print('PASS reconnect, decrypted history, recovery, new browser locked out of old key')
    finally:
        b.close()
